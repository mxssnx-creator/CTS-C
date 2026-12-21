import runpy
import unittest
from pathlib import Path

choose = runpy.run_path(str(Path(__file__).with_name("pause-candidates.py")))
projection = runpy.run_path(str(Path(__file__).with_name("stage-tape-screen.py")))


def row(**overrides):
    return dict(dict(stage="base", coord="normal", tpStep="6", long="20", short="-4",
                     last="2", pause="3", fold="0", post="40", gain="15", loss="10",
                     minPF="1.12"), **overrides)


class Selection(unittest.TestCase):
    def test_exact_floors(self):
        plan = dict(tpStepPfMultipliers={"6": 1.5}, rangeMinPF={"Short": 1.3},
                    stageMinPfGrowthFactor=2, mainProfitFactor=1.15)
        floor = projection["distance_floor"]
        self.assertAlmostEqual(floor(dict(plan=plan), "v5_Trend_Minimal_tp6_sl2_fx", "base"), 1.09)
        self.assertAlmostEqual(floor(dict(plan=plan), "v5_Trend_Minimal_tp6_sl2_fx", "real"), 1.18)
        self.assertAlmostEqual(floor(dict(plan=plan), "v5_A_B_Short_tp8_sl4_fx", "main"), 1.36)

    def test_no_second_fold_leak_or_sibling_approval(self):
        rows = [row(), row(last="-5", fold="1", gain="1000"), row(stage="main", tpStep="10", last="-2"),
                row(stage="real", post="29", gain="1000"), row(stage="exec", gain="11")]
        selected = choose["select"](rows)
        plan = choose["replay_plan"]({"strategyIndicationTypes": ["Signals"]}, selected)
        book = plan["strategyExecWindows"]
        self.assertEqual(list(map(lambda x: len(x["selected"]), book.values())), [2, 2, 1, 1])
        self.assertEqual(book["base"]["selected"][1]["pause"], 3)
        self.assertEqual(book["base"]["selected"][1]["shortPolarity"], "negative")
        self.assertEqual(book["main"]["selected"][1]["minimalPolarity"], "negative")
        self.assertEqual(book["main"]["selected"][1]["tpStep"], 10)
        self.assertEqual(plan["strategyIndicationTypes"], ["Signals"])
        with self.assertRaises(ValueError):
            choose["select"]([row(), row()])
        with self.assertRaises(ValueError):
            choose["select"]([row(), row(coord="dca")])

    def test_next_is_distinct_and_never_uses_confirmation_to_choose(self):
        rows = [row(pause='0', next='2', last='-5'), row(pause='0', next='4', gain='20'),
                row(pause='0', next='5', fold='1', gain='1000')]
        plan = choose['replay_plan']({}, choose['select'](rows))
        self.assertEqual(plan['strategyExecWindows']['base']['selected'][1]['next'], 4)
        for bad in [row(next='3'), row(pause='0', next='6'), row(pause='0', next='2', last='0')]:
            with self.assertRaises(ValueError):
                choose['select']([bad])

    def test_independent_modes_need_sized_confirmation_in_training_only(self):
        rows = [row(pause='0'), row(), row(pause='0', next='2'),
                row(stage='exec', gain='100', cashGain='1', cashLoss='2'),
                row(stage='main', gain='100', cashGain='nan', cashLoss='1'),
                row(stage='main', fold='1', gain='999')]
        self.assertEqual(len(choose['select'](rows)), 1)
        self.assertEqual(len(choose['select'](rows, by_mode=True)), 3)
