import unittest

import neon_sync


class StatusMatrixCutoffTests(unittest.TestCase):
    def setUp(self):
        self.rows = [
            {"d": "2026-12-03", "code": "E1", "name": "CHECK IN 2:03",
             "inT": "14:03", "outT": "18:15", "dur": "4:12"},
            {"d": "2026-12-03", "code": "E2", "name": "CHECK IN 2:10",
             "inT": "14:10", "outT": "18:15", "dur": "4:05"},
            {"d": "2026-12-03", "code": "E3", "name": "CHECK IN 2:11",
             "inT": "14:11", "outT": "18:15", "dur": "4:04"},
            {"d": "2026-12-03", "code": "E4", "name": "NO OUT PUNCH",
             "inT": "14:03", "outT": "", "dur": "4:12"},
        ]

    def test_cutoff_applies_only_to_status_matrix(self):
        matrix = neon_sync.build_matrix(self.rows, status_matrix=True)
        date_column = matrix[0].index("3/12/2026")
        statuses = {row[1]: row[date_column] for row in matrix[1:]}

        self.assertEqual(statuses["CHECK IN 2:03"], "H")
        self.assertEqual(statuses["CHECK IN 2:10"], "H")
        self.assertEqual(statuses["CHECK IN 2:11"], "A")
        self.assertEqual(statuses["NO OUT PUNCH"], "NOP")

    def test_other_matrix_status_rules_are_unchanged(self):
        matrix = neon_sync.build_matrix(self.rows)
        date_column = matrix[0].index("3/12/2026")
        statuses = {row[1]: row[date_column] for row in matrix[1:]}

        self.assertEqual(statuses["CHECK IN 2:03"], "A")
        self.assertEqual(statuses["NO OUT PUNCH"], "NOP")


if __name__ == "__main__":
    unittest.main()
