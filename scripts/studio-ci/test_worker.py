import copy
import unittest
from unittest.mock import patch

import worker


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.run = {
            "id": 11,
            "run_attempt": 2,
            "repository": {"id": worker.REPO_ID},
            "head_repository": {"id": worker.REPO_ID},
            "event": "push",
            "head_branch": "main",
            "workflow_id": 393541598,
            "path": worker.WORKFLOW,
            "status": "queued",
            "head_sha": "a" * 40,
        }
        self.job = {
            "id": 33,
            "name": "offline-regressions",
            "status": "queued",
            "runner_id": 0,
            "labels": ["userscripts-ci-11-2"],
            "run_id": 11,
            "run_attempt": 2,
            "head_sha": "a" * 40,
        }

    def test_exact_attempt_and_fork_pr(self):
        for changes in ({}, {"event": "pull_request", "head_repository": {"id": 123}}):
            with (
                self.subTest(changes=changes),
                patch.object(worker, "pages", return_value=[self.job]),
            ):
                result = worker.candidate({**self.run, **changes})
                self.assertEqual(
                    (result["run"], result["attempt"], result["job"]), (11, 2, 33)
                )

    def test_refuses_unrelated_workflow_and_privileged_events(self):
        for changes in (
            {"path": ".github/workflows/other.yml"},
            {"workflow_id": 1},
            {"event": "pull_request_target"},
            {"repository": {"id": 9}},
            {"head_branch": "other"},
            {"head_repository": {"id": 1}},
        ):
            with (
                self.subTest(changes=changes),
                patch.object(worker, "pages", side_effect=AssertionError),
            ):
                self.assertIsNone(worker.candidate({**self.run, **changes}))

    def test_accepts_only_the_single_unassigned_matching_job(self):
        for change in (
            {"runner_id": 9},
            {"status": "completed"},
            {"run_attempt": 1},
            {"labels": ["self-hosted"]},
            {"head_sha": "b" * 40},
            {"run_id": 12},
            {"name": "publisher"},
        ):
            with (
                self.subTest(change=change),
                patch.object(worker, "pages", return_value=[{**self.job, **change}]),
            ):
                self.assertIsNone(worker.candidate(self.run))
        with patch.object(
            worker, "pages", return_value=[self.job, copy.copy(self.job)]
        ):
            self.assertIsNone(worker.candidate(self.run))


if __name__ == "__main__":
    unittest.main()
