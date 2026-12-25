"""The limits on running patterns count CPU time: a busy machine drops no guard."""
import importlib.util
import os
import re
import time
import unittest
from importlib.machinery import SourceFileLoader

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@unittest.skipUnless(hasattr(os, "fork"), "without fork patterns are not limited")
class PatternLimitTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        loader = SourceFileLoader("compound_cli", os.path.join(REPO, "bin", "compound"))
        cls.cli = importlib.util.module_from_spec(importlib.util.spec_from_loader("compound_cli", loader))
        loader.exec_module(cls.cli)

    def test_a_child_that_waits_past_the_limit_but_computes_little_is_heard(self):
        def work(report):
            time.sleep(1.2)  # what waiting for a processor is: time by the clock, none of the CPU's
            report("done")
        self.assertEqual(self.cli.in_child(work, 1.0), ["done"])

    def test_a_pattern_without_end_is_stopped_at_its_cpu_time(self):
        def work(report):
            report("begun")
            re.search(r"(a+)+$", "a" * 60 + "b")
            report("ended")
        began = time.monotonic()
        self.assertEqual(self.cli.in_child(work, 1.0), ["begun"])
        self.assertLess(time.monotonic() - began, 1.0 + self.cli.GRACE_S + 5)

    def test_a_child_that_only_waits_is_given_up_on(self):
        began = time.monotonic()
        self.assertEqual(self.cli.in_child(lambda report: time.sleep(60), 0.05), [])
        self.assertLess(time.monotonic() - began, 30)

    def test_a_guard_without_end_leaves_the_others_their_answer(self):
        hits, unfinished, never = self.cli.run_guards([["needle"], ["(a+)+$"], ["other"]], "needle " + "a" * 60 + "b", 1.0)
        self.assertEqual((hits, unfinished, never), ([0], [1], [2]))


if __name__ == "__main__":
    unittest.main()
