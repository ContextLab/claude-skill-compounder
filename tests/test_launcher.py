"""bin/compound-mod: the CLI as the mod starts it. It must be bin/compound in all but speed."""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)


class LauncherTest(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        # A space in the path: the launcher finds the CLI beside itself.
        self.bin = os.path.join(self.tmp, "a package", "bin")
        self.project = os.path.join(self.tmp, "project")
        self.home = os.path.join(self.tmp, "home")
        # The launcher runs `python3`: the one that runs this test.
        self.path = os.path.join(self.tmp, "path")
        for path in (self.bin, self.project, self.home, self.path):
            os.makedirs(path)
        for name in ("compound", "compound-mod"):
            shutil.copy2(os.path.join(REPO, "bin", name), os.path.join(self.bin, name))
        os.symlink(sys.executable, os.path.join(self.path, "python3"))
        self.cli = os.path.join(self.bin, "compound")
        self.mod = os.path.join(self.bin, "compound-mod")
        self.cache = os.path.join(self.tmp, "cache")

    def run_cli(self, program, *args, stdin="", cwd=None):
        env = {"HOME": self.home, "PATH": self.path + os.pathsep + os.environ.get("PATH", ""),
               # Pythons differ in where they keep bytecode (Apple's: under ~/Library): say where.
               "PYTHONPYCACHEPREFIX": self.cache,
               "COMPOUND_HOME": os.path.join(self.home, "store"), "COMPOUND_CLAUDE_DIR": os.path.join(self.home, "claude"),
               "COMPOUND_PROJECT": self.project, "CLAUDE_CODE_SESSION_ID": "launcher"}
        done = subprocess.run([program] + list(args), input=stdin, capture_output=True, text=True, encoding="utf-8",
                              env=env, cwd=cwd or self.project, timeout=60)
        return done.returncode, done.stdout, done.stderr

    def test_it_answers_as_the_cli_does(self):
        call = json.dumps({"tool": "Bash", "input": {"command": "ls"}})
        for args, stdin in ((["--help"], ""), (["list", "--json"], ""), (["check", "--guards"], call), (["check"], "not json"),
                            (["show", "no-such-lesson"], ""), (["no-such-command"], ""), ([], ""),
                            (["events", "--json", "--since", "a b"], "")):
            with self.subTest(args=args):
                self.assertEqual(self.run_cli(self.mod, *args, stdin=stdin), self.run_cli(self.cli, *args, stdin=stdin))

    def test_an_event_with_any_text_is_written(self):
        text = "caf\u00e9 \u2192 'quoted' \"twice\" $HOME `x`"
        code, _out, err = self.run_cli(self.mod, "log", stdin=json.dumps({"type": "guard", "lesson": "x", "text": text}, ensure_ascii=False))
        self.assertEqual((code, err), (0, ""))
        code, out, _err = self.run_cli(self.cli, "events", "--json")
        self.assertEqual([event["text"] for event in json.loads(out)], [text])

    def test_the_bytecode_is_kept_and_made_again_when_the_file_changes(self):
        self.run_cli(self.mod, "--help")
        kept = [name for _root, _dirs, names in os.walk(self.cache) for name in names if name.startswith("compound")]
        self.assertEqual(len(kept), 1, kept)
        with open(self.cli, encoding="utf-8") as handle:
            source = handle.read()
        changed = source.replace("def main(argv):\n", "def main(argv):\n    print('the changed file ran')\n", 1)
        self.assertNotEqual(changed, source)
        with open(self.cli, "w", encoding="utf-8") as handle:
            handle.write(changed)
        self.assertTrue(self.run_cli(self.mod, "--help")[1].startswith("the changed file ran\n"))

    @unittest.skipIf(os.geteuid() == 0, "root can write anywhere")
    def test_a_package_that_cannot_be_written_still_runs(self):
        os.mkdir(self.cache)
        for path in (self.bin, self.cache):
            os.chmod(path, stat.S_IRUSR | stat.S_IXUSR)
            self.addCleanup(os.chmod, path, stat.S_IRWXU)
        code, out, err = self.run_cli(self.mod, "list", "--json")
        self.assertEqual((code, err), (0, ""))
        json.loads(out)
        self.assertEqual(sorted(os.listdir(self.bin)), ["compound", "compound-mod"])
        self.assertEqual(os.listdir(self.cache), [])

    def test_nothing_is_imported_from_the_directory_the_call_runs_in(self):
        for name in ("json.py", "re.py", "compound.py", "argparse.py", "fcntl.py"):
            with open(os.path.join(self.project, name), "w") as handle:
                handle.write("raise SystemExit('planted')\n")
        code, out, err = self.run_cli(self.mod, "list", "--json", cwd=self.project)
        self.assertEqual((code, err), (0, ""))
        json.loads(out)

    def test_it_takes_less_cpu_than_the_cli(self):
        def cpu(program):
            before = os.times()
            for _ in range(5):
                self.run_cli(program, "check", stdin='{"tool":"Bash","input":{"command":"ls"}}')
            after = os.times()
            return after.children_user + after.children_system - before.children_user - before.children_system
        self.run_cli(self.mod, "--help")
        self.assertLess(cpu(self.mod), cpu(self.cli) * 0.8)


if __name__ == "__main__":
    unittest.main()
