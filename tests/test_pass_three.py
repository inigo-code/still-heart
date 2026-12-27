import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

from app import engine, jobs, library, main, settings, signin, words
from test_fixes import JobsTestCase


class TestPlainWords(unittest.TestCase):
    def test_no_raw_text_reaches_the_screen(self):
        for raw in (
            "[pixiv][error] HttpError: '403 Forbidden' for 'https://x.test/a'",
            "[urllib3][warning] NameResolutionError: getaddrinfo failed",
            "[error] uv trampoline failed to canonicalize script path",
            "KeyError: 'title'",
        ):
            text = words.gallery(raw)
            self.assertTrue(text.endswith("."), raw)
            self.assertNotRegex(text, r"[\[\]\"/]|Error")
        self.assertEqual(words.gallery("getaddrinfo failed"), words.NO_CONNECTION)

    def test_numbers_in_a_link_are_not_a_reason(self):
        text = words.gallery("[error] Failed to open https://site.test/post/429/401 for reading")
        self.assertEqual(text, words.NOTHING_SENT)

    def test_a_saved_raw_error_is_cleaned(self):
        self.assertEqual(words.kept("[x][error] '429 Too Many Requests' for 'https://x'"), words.WAIT)
        self.assertEqual(words.kept("Interrupted when Still Heart closed."), "Interrupted when Still Heart closed.")

    def test_sign_in_is_still_offered(self):
        job = {"status": "error", "error": words.NOTHING_SENT, "problem": "login required", "url": "https://www.pixiv.net/a"}
        self.assertEqual(signin.needs(job), "pixiv")


class TestChanges(JobsTestCase):
    def test_only_changed_jobs_are_sent(self):
        one = jobs.create_job("https://a.test/1")["id"]
        two = jobs.create_job("https://a.test/2")["id"]
        first = jobs.changes(-1)
        self.assertEqual({j["id"] for j in first["jobs"]}, {one, two})
        self.assertEqual(jobs.changes(first["rev"])["jobs"], [])
        jobs.update_job(two, status="downloading")
        later = jobs.changes(first["rev"])
        self.assertEqual([j["id"] for j in later["jobs"]], [two])
        self.assertEqual(set(later["ids"]), {one, two})

    def test_a_quiet_change_goes_with_the_next_one(self):
        one = jobs.create_job("https://a.test/1")["id"]
        two = jobs.create_job("https://a.test/2")["id"]
        seen = jobs.changes(-1)["rev"]
        jobs.update_job(one, quiet=True, title="Named")
        jobs.update_job(two, title="Other")
        self.assertEqual({j["id"] for j in jobs.changes(seen)["jobs"]}, {one, two})


class TestSaving(JobsTestCase):
    def test_history_and_scans_come_back(self):
        scan = jobs.create_job("https://a.test/s", kind="scan")["id"]
        jobs.update_job(scan, add_item={"index": 1, "pos": 1, "filename": "a"})
        jobs.update_job(scan, status="done")
        jobs.flush()
        self.assertNotIn("items", json.loads(jobs.HISTORY_PATH.read_text())[0])
        jobs._jobs.clear()
        jobs.load_history()
        self.assertEqual(jobs.get_items(scan)[0]["filename"], "a")

    def test_a_damaged_job_does_not_stop_the_app(self):
        jobs.HISTORY_PATH.write_text(json.dumps([{"id": "a", "url": "u", "status": "done", "progress": 5, "files": "x"}, 7]))
        jobs.load_history()
        self.assertEqual(jobs.all_jobs()[0]["files_count"], 0)

    def test_an_older_scans_file_is_read(self):
        jobs.SCANS_PATH.write_text(json.dumps([{"id": "s", "url": "u", "kind": "scan", "status": "done", "items": [{"index": 1}]}]))
        jobs.load_history()
        self.assertEqual(len(jobs.get_items("s")), 1)

    def test_a_burst_is_one_write(self):
        with mock.patch.object(jobs, "_write_json", return_value=True) as write:
            for n in range(30):
                jobs.create_job(f"https://a.test/{n}")
            jobs.flush()
        self.assertLessEqual(write.call_count, 2)


class TestCheckAgain(JobsTestCase):
    def test_a_finished_album_keeps_its_files(self):
        jid = jobs.create_job("https://a.test/1")["id"]
        jobs.update_job(jid, add_file="C:\\a.jpg")
        jobs.update_job(jid, status="done")
        jobs.requeue_job(jid)
        self.assertEqual(jobs.files_of(jid), ["C:\\a.jpg"])
        self.assertEqual(jobs.update_job(jid, status="done")["status_line"], "Nothing new")

    def test_a_failed_one_starts_over(self):
        jid = jobs.create_job("https://a.test/1")["id"]
        jobs.update_job(jid, add_file="C:\\a.jpg")
        jobs.update_job(jid, status="error")
        jobs.requeue_job(jid)
        self.assertEqual(jobs.files_of(jid), [])


class TestLibrary(unittest.TestCase):
    def setUp(self):
        library.forget()
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / "site").mkdir()
        for n, name in enumerate(("b.jpg", "a.png", "clip.mp4", "note.txt")):
            (self.root / "site" / name).write_bytes(b"x" * (n + 1))

    def tearDown(self):
        self.tmp.cleanup()
        library.forget()

    def test_pages_sorts_and_counts(self):
        out = library.page(self.root, sort="name", limit=2)
        self.assertEqual([f["name"] for f in out["files"]], ["a.png", "b.jpg"])
        self.assertEqual((out["total"], out["counts"]["video"]), (3, 1))
        rest = library.page(self.root, sort="name", limit=2, offset=2)
        self.assertEqual([f["name"] for f in rest["files"]], ["clip.mp4"])
        self.assertEqual(library.page(self.root, kind="video")["total"], 1)
        self.assertEqual(library.page(self.root, query="SITE/a")["total"], 1)

    def test_the_folder_is_read_once_until_something_is_saved(self):
        with mock.patch.object(library, "_walk", wraps=library._walk) as walk:
            for word in ("", "a", "ab"):
                library.page(self.root, query=word, stamp=1)
            self.assertEqual(walk.call_count, 1)
            library.page(self.root, stamp=2)
            self.assertEqual(walk.call_count, 2)


class TestThumbs(unittest.TestCase):
    def test_a_small_copy_is_kept_and_pruned(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as folder, mock.patch.object(main, "POSTER_DIR", Path(folder) / "posters"):
            picture = Path(folder) / "big.png"
            Image.new("RGB", (1600, 1200), "red").save(picture)
            data, ctype = main._local_thumb(picture)
            self.assertEqual(ctype, "image/webp")
            self.assertEqual(len(list(main.POSTER_DIR.iterdir())), 1)
            with mock.patch.object(main, "shrink_thumb") as again:
                self.assertEqual(main._local_thumb(picture)[0], data)
            again.assert_not_called()
            main.prune_kept_thumbs(limit=0)
            self.assertEqual(list(main.POSTER_DIR.iterdir()), [])


class TestNames(unittest.TestCase):
    """A link straight to a picture has no title, artist, date or number."""

    def _name(self, form, **known):
        from gallery_dl import formatter

        return formatter.parse(form).format_map({"category": "site", "filename": "pic", "extension": "jpg", **known})

    def test_missing_parts_are_left_out(self):
        for form in filter(None, settings.FILENAME_PRESETS.values()):
            self.assertEqual(self._name(form), "pic.jpg")
        for parts in filter(None, settings.DIRECTORY_PRESETS.values()):
            self.assertEqual([name for name in map(self._name, parts) if name], ["site"])

    def test_known_parts_are_as_before(self):
        known = {"title": "Dusk", "id": 55, "num": 7, "author": "Ann", "date": datetime(2026, 5, 1)}
        names = {key: self._name(form, **known) for key, form in settings.FILENAME_PRESETS.items() if form}
        self.assertEqual(names, {"original": "pic.jpg", "numbered": "0007_pic.jpg", "titled": "Dusk_007.jpg", "id": "55_007.jpg"})
        self.assertEqual([self._name(p, **known) for p in settings.DIRECTORY_PRESETS["site_date"]], ["site", "2026-05", "Ann"])


class TestCloseAll(unittest.TestCase):
    def test_one_call_ends_every_download(self):
        procs = {str(n): mock.Mock(pid=n, poll=lambda: None) for n in (11, 12)}
        with mock.patch.dict(engine._procs, procs, clear=True), mock.patch.object(engine.subprocess, "run") as run:
            engine.kill_all()
        self.assertEqual(run.call_count, 1)
        self.assertIn("12", run.call_args.args[0])


if __name__ == "__main__":
    unittest.main()
