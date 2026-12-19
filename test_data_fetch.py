import unittest

import data_fetch


class ESSLSourceRoutingTests(unittest.TestCase):
    def test_alims_locations_use_alims_url(self):
        for location in data_fetch.ALIMS_LOCATIONS:
            self.assertEqual(data_fetch._source_url(location), data_fetch.ALIMS_URL)

    def test_other_locations_use_current_url(self):
        for location in data_fetch.LOCATION_MAP:
            if location not in data_fetch.ALIMS_LOCATIONS:
                self.assertEqual(data_fetch._source_url(location), data_fetch.URL)


if __name__ == "__main__":
    unittest.main()
