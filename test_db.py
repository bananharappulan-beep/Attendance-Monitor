import unittest

import pandas as pd

import db


class PrepareRowsTimeHeaderTests(unittest.TestCase):
    def test_reads_punch_times_with_hyphenated_headers(self):
        frame = pd.DataFrame(
            [["2026-12-15", "E1", "Example", "09:15 AM", "05:30 PM"]],
            columns=["Date", "Employee Code", "Employee Name", "IN-TIME", "OUT-TIME"],
        )

        rows, _ = db.prepare_rows(frame)

        self.assertEqual(rows[0][10:12], (db.parse_time("09:15 AM"), db.parse_time("05:30 PM")))

    def test_reads_punch_times_with_punch_prefix_headers(self):
        frame = pd.DataFrame(
            [["2026-12-15", "E1", "Example", "09:15 AM", "05:30 PM"]],
            columns=[
                "Date", "Employee Code", "Employee Name", "Punch In Time", "Punch Out Time"
            ],
        )

        rows, _ = db.prepare_rows(frame)

        self.assertEqual(rows[0][10:12], (db.parse_time("09:15 AM"), db.parse_time("05:30 PM")))


if __name__ == "__main__":
    unittest.main()
