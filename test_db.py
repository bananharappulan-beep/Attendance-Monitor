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

    def test_reads_compact_essl_report_headers(self):
        frame = pd.DataFrame(
            [[
                "2026-12-29", "M26F1883", "FARIS", "10:25:42", "18:15:54",
                "7:50", "00:00", "7:50",
            ]],
            columns=[
                "Attendance Date", "E. Code", "Name", "InTime", "OutTime",
                "Work Dur.", "OT", "Tot. Dur.",
            ],
        )

        rows, _ = db.prepare_rows(frame)

        self.assertEqual(rows[0][0:3], (db.parse_date("2026-12-29"), "M26F1883", "FARIS"))
        self.assertEqual(
            rows[0][10:12],
            (db.parse_time("10:25:42"), db.parse_time("18:15:54")),
        )
        self.assertEqual(rows[0][12], db.parse_interval("7:50"))
        self.assertEqual(rows[0][17], db.parse_interval("00:00"))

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
