"""What `compound events` passes over unparsed must never change what it prints."""
import contextlib
import importlib.util
import io
import json
import os
import shutil
import tempfile
import unittest
from importlib.machinery import SourceFileLoader

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A, B = "aaaaaaaa-1111", "bbbbbbbb-2222"


def event(kind, session, minute, **more):
    return dict({"ts": "2026-12-20T10:%02d:00Z" % minute, "type": kind, "session": session, "project": "/work/x"}, **more)


EVENTS = [
    event("capture", A, 0, id="c1", failed="x", fixed="y"),
    event("capture", B, 1, id="c2", failed="x", fixed="y"),
    event("judge", A, 2, moment="capture", verdict="yes"),
    event("guard", B, 3, lesson="learn", text='grep "learn" %s' % A),
    event("recall", A, 4, lesson="one", ineffective=True),
    event("recall", B, 5, lesson="two", ineffective=True),
    event("recall", B, 6, lesson="three", ineffective=True),
    event("recall", B, 7, lesson="four", ineffective=True),
    event("skip", B, 8, why="no", settles="c2"),
    event("learn", A, 9, lesson="one", update=True, settles="none"),
    event("rm", A, 10, lesson="two"),
    event("skill", A, 11, lesson="three"),
    event("promote", A, 12, lesson="new", was="four"),
    event("insight", "insights", 13, id="in-1", text="a finding", source="facet"),
    event("insight", "insights", 14, id="in-2", text="another", source="facet"),
    event("insight", "insights", 15, id="in-3", text="a third", source="facet"),
    event("remind", A, 16, insights=["in-1"]),
    event("remind", B, 17, insights=["in-1"]),
    event("remind", "cccc", 18, insights=["in-1"]),
    event("skip", A, 19, why="no", settles="in-2"),
    event("index", "s\u00e9ance", 20),
]


class LogReadingTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.home, True)
        kept = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(kept)))
        os.environ.update(COMPOUND_HOME=self.home, COMPOUND_CLAUDE_DIR=os.path.join(self.home, "claude"),
                          COMPOUND_NOW="1797760000")
        loader = SourceFileLoader("compound_cli", os.path.join(REPO, "bin", "compound"))
        self.cli = importlib.util.module_from_spec(importlib.util.spec_from_loader("compound_cli", loader))
        loader.exec_module(self.cli)
        lines = [json.dumps(one, separators=(",", ":"), ensure_ascii=False) for one in EVENTS]
        lines[8] = json.dumps(EVENTS[8])  # written with spaces, by hand
        lines.insert(3, '{"ts":"2026-12-20T10:02:30Z","type":"ind')  # cut short
        with open(os.path.join(self.home, "events.jsonl"), "w", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")

    def printed(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(self.cli.main(["events", "--json"] + list(args)), 0)
        return json.loads(out.getvalue()), err.getvalue()

    def test_a_session_or_a_type_gives_exactly_its_own_events(self):
        for args, wanted in ((["--session", A], lambda e: e["session"] == A),
                             (["--session", "s\u00e9ance"], lambda e: e["session"] == "s\u00e9ance"),
                             (["--type", "learn"], lambda e: e["type"] == "learn"),
                             (["--type", "recall", "--session", B], lambda e: e["type"] == "recall" and e["session"] == B),
                             ([], lambda e: True)):
            with self.subTest(args=args):
                got, err = self.printed(*args)
                self.assertEqual(got, [one for one in EVENTS if wanted(one)])
                self.assertIn("1 line(s)", err)

    def test_what_is_unsettled_is_what_the_whole_log_says(self):
        every, some = self.cli.read_events()[0], self.cli.read_events("type", self.cli.UNSETTLED_TYPES)[0]
        self.assertLess(len(some), len(every))
        clock = self.cli.now()
        self.assertEqual(self.cli.unsettled(some, clock), self.cli.unsettled(every, clock))
        self.assertEqual(self.cli.insight_states(some, clock), self.cli.insight_states(every, clock))
        got, _err = self.printed("--unsettled")
        self.assertEqual([one["id"] for one in got], ["c1", "in-3"])


    def test_what_a_lesson_is_counted_for_is_what_the_whole_log_says(self):
        every, some = self.cli.read_events()[0], self.cli.read_events("type", self.cli.COUNT_TYPES)[0]
        self.assertLess(len(some), len(every))
        items = [{"name": name, "level": "user", "kind": "lesson", "path": "/x/" + name} for name in ("one", "two", "learn")]
        self.assertEqual(self.cli.tally(some, items, "/work/x"), self.cli.tally(every, items, "/work/x"))
        self.assertGreater(sum(sum(counts.values()) for counts, _recalls in self.cli.tally(every, items, "/work/x")), 0)

    def test_the_index_and_met_read_every_type_they_ask_about(self):
        every = self.cli.read_events()[0]
        self.assertEqual([e for e in self.cli.read_events("type", ["learn"])[0] if e["type"] == "learn"],
                         [e for e in every if e["type"] == "learn"])
        self.assertEqual([e for e in self.cli.read_events("type", ["met", "capture"])[0] if e["type"] in ("met", "capture")],
                         [e for e in every if e["type"] in ("met", "capture")])


if __name__ == "__main__":
    unittest.main()
