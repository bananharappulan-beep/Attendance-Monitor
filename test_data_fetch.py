import unittest
from unittest.mock import Mock

import data_fetch


class CheckboxTests(unittest.TestCase):
    def test_does_not_toggle_an_already_checked_filter(self):
        checkbox = Mock()
        checkbox.count.return_value = 1
        checkbox.is_checked.return_value = True
        labeled = Mock()
        labeled.first = checkbox
        frame = Mock()
        frame.get_by_label.return_value = labeled

        data_fetch.tick(frame, "Filter Employee")

        checkbox.check.assert_not_called()
        frame.get_by_text.assert_not_called()

    def test_checks_an_unchecked_filter(self):
        checkbox = Mock()
        checkbox.count.return_value = 1
        checkbox.is_checked.return_value = False
        labeled = Mock()
        labeled.first = checkbox
        frame = Mock()
        frame.get_by_label.return_value = labeled

        data_fetch.tick(frame, "Filter Employee")

        checkbox.check.assert_called_once_with(timeout=3000)


class ReportFormTests(unittest.TestCase):
    def test_reuses_visible_report_form(self):
        generate = Mock()
        generate.count.return_value = 1
        generate.is_visible.return_value = True
        location = Mock()
        location.count.return_value = 1
        frame = Mock()
        frame.get_by_text.return_value = generate
        frame.locator.return_value = location
        page = Mock()
        page.frames = [frame]

        result = data_fetch.open_report_form(page)

        self.assertIs(result, frame)
        page.get_by_text.assert_not_called()


class SelectLocationTests(unittest.TestCase):
    def test_waits_until_employee_location_dropdown_is_enabled(self):
        location_select = Mock()
        location_select.is_enabled.side_effect = [False, False, True, True]
        location_select.locator.return_value.all_inner_texts.return_value = [
            "Bangalore",
            "Manjeri",
        ]
        location_select.select_option.return_value = None

        employee_location = Mock()
        employee_location.count.return_value = 1
        employee_location.first = location_select

        frame = Mock()
        frame.locator.return_value = employee_location

        selected = data_fetch.select_location(frame, "Manjeri")

        self.assertEqual(selected, "Manjeri")
        location_select.select_option.assert_called_once_with(label="Manjeri")
        self.assertEqual(frame.wait_for_timeout.call_count, 2)


class ReportDownloadTests(unittest.TestCase):
    def test_returns_captured_download(self):
        download = Mock()
        generate = Mock()
        generate.first = generate
        frame = Mock()
        frame.get_by_text.return_value = generate
        page = Mock()
        page.on.side_effect = lambda _event, callback: setattr(
            page, "download_handler", callback
        )
        generate.click.side_effect = lambda: page.download_handler(download)

        result = data_fetch._wait_for_report_download(
            page, frame, "Manjeri", "2026-12-19", "2026-12-19"
        )

        self.assertIs(result, download)
        page.remove_listener.assert_called_once()

    def test_no_record_response_does_not_wait_for_download_timeout(self):
        generate = Mock()
        generate.first = generate
        frame = Mock()
        frame.get_by_text.return_value = generate
        frame.locator.return_value.inner_text.return_value = "Error:No Record Found"
        page = Mock()

        with self.assertRaises(data_fetch.NoRecordsFound):
            data_fetch._wait_for_report_download(
                page, frame, "Bangalore", "2026-11-02", "2026-12-21"
            )

        page.wait_for_timeout.assert_not_called()
        page.remove_listener.assert_called_once()


if __name__ == "__main__":
    unittest.main()
