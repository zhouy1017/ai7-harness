"""只用数字构造最小来源账。"""
from pathlib import Path
import struct
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "novels"))
from benchmark import audit, copy_errors, difference, offers


def pack(entries):
    data = bytearray()
    for kind, flag, left, right in entries:
        data.extend((kind, flag))
        for ids in (left, right):
            data.extend(struct.pack(f"<I{len(ids)}I", len(ids), *ids))
    return data


class Difference(unittest.TestCase):
    def check_change(self, original, before, after):
        return audit([difference(pack(original + before), pack(original + after))])

    def test_must_not_promote_an_incomplete_split_to_an_automatic_heir(self):
        result = self.check_change(
            [(0, 0, [0], [0, 1])],
            [(5, 0, [0], [1]), (7, 0, [], [0])],
            [(2, 0, [0], [1]), (7, 0, [], [0])],
        )
        self.assertEqual(result["new_wrong"], 0)
        self.assertEqual(result["new_incomplete_auto"], 1)

    def test_merge_checks_even_sources_outside_the_changed_links(self):
        result = self.check_change(
            [(0, 0, [0], [0]), (0, 0, [1], [0])],
            [(5, 0, [0], [0]), (6, 0, [1], [])],
            [(1, 0, [0], [0]), (6, 0, [1], [])],
        )
        self.assertEqual(result["new_incomplete_auto"], 1)

    def test_exact_split_can_be_approved(self):
        result = self.check_change(
            [(0, 0, [0], [0, 1])],
            [(5, 0, [0], [1]), (7, 0, [], [0])],
            [(3, 0, [0], [0, 1])],
        )
        self.assertEqual(result["recovered"], 1)
        self.assertEqual(result["new_incomplete_auto"], 0)

    def test_a_wrong_automatic_copy_can_be_hidden_inside_a_former_candidate_set(self):
        result = self.check_change(
            [(0, 0, [0], [1]), (0, 1, [0], [0])],
            [(5, 0, [0], [0, 1])],
            [(1, 0, [0], [0]), (7, 0, [], [1])],
        )
        self.assertEqual((result["lost"], result["new_wrong"]), (1, 1))

    def test_copy_owners_are_counted_once_per_source_even_after_splitting(self):
        raw = pack([(0, 0, [0], []), (0, 0, [1], [2]), (0, 0, [2], [3]), (0, 2, [3], []),
                    (0, 1, [0], [0]), (0, 1, [0], [1]), (0, 1, [1], [4]), (0, 1, [2], [5]),
                    (0, 1, [3], [6]), (0, 1, [1], [2]),
                    (3, 1, [0], [0, 1]), (1, 1, [1], [4]), (5, 0, [2], [3, 5]),
                    (1, 0, [3], [6]), (7, 0, [], [2])])
        self.assertEqual(copy_errors(raw), {"deleted": [0], "surviving": [1]})

    def test_a_cut_is_offered_once_and_only_past_both_limits(self):
        def row(groups, removed, missed, old, blank=0, wrong=0):
            return dict(groups=groups, removed=removed, missed_delete=missed, old=old,
                        blank=blank, wrong=wrong, ghost=0)
        rows = [row(11, 40, 0, 50, wrong=2), row(10, 9, 1, 50, wrong=3), row(0, 9, 0, 9),
                row(0, 10, 0, 51, wrong=1), row(0, 10, 0, 51, blank=1)]
        self.assertEqual(offers(rows), {
            "rounds": {"questions": 1, "cut_only": 2, "neither": 2},
            "wrong": {"questions": 2, "cut_only": 3, "neither": 1}})

    def test_a_blank_follows_its_neighbor(self):
        result = self.check_change(
            [(0, 2, [0], [])],
            [(6, 0, [0], []), (7, 0, [], [0])],
            [(1, 0, [0], [0])],
        )
        self.assertEqual((result["new_wrong"], result["new_incomplete_auto"]), (0, 0))
        self.assertEqual(result["blank"], 1)
