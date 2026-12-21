import importlib.util
import json
import tempfile
import unittest
from pathlib import Path


MODULE_PATH = Path(__file__).with_name('tp-defaults.py')
SPEC = importlib.util.spec_from_file_location('tp_defaults', MODULE_PATH)
tp_defaults = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(tp_defaults)


def item(config, side, suffix):
    return {
        'id': f'[{suffix}]', 'config': config, 'side': side, 'count': 12,
        'profit': 12, 'loss': 6, 'floor': 1.2,
    }


def totals(n, post, gain, loss, cash_gain, cash_loss):
    return {
        'n': n, 'post': post, 'g': gain, 'l': loss, 'cg': cash_gain, 'cl': cash_loss,
        'adds': 0, 'raised': 0, 'funded': 0, 'fg': 0, 'fl': 0, 'fee': 0,
    }


class ExactLaneScreenTests(unittest.TestCase):
    def screen_runs(self, runs):
        with tempfile.TemporaryDirectory() as directory:
            paths = []
            for index, run in enumerate(runs):
                path = Path(directory) / f'run-{index}.json'
                path.write_text(json.dumps(run), encoding='utf-8')
                paths.append(path)
            return list(tp_defaults.screen(paths))

    def screen_run(self, run):
        return self.screen_runs([run])

    def test_keeps_window_branch_direction_and_cash_pf_independent(self):
        geometry = 'v5_Trend_Micro_tp5_sl3_fx_hash'
        long_10 = geometry + '.branch2.base10-0-1'
        long_20 = geometry + '.branch2.base20-0-1'
        short_10 = long_10
        data = {
            'symbol': 'BTC-USDT', 'coord': 'dca', 'plan': 'trail', 'lookbacks': [20],
            'endWindow': 5, 'autoPf': True, 'warmup': 7200, 'split': 14400,
            'baseSets': [item(long_10, 'long', 'a'), item(long_20, 'long', 'b'), item(short_10, 'short', 'c')],
            'laneRows': {
                f'0|base|{long_10}|long': totals(4, 2, 8, 2, 8, 4),
                f'1|base|{long_10}|long': totals(4, 4, 1, 2, 1, 2),
                f'0|base|{long_20}|long': totals(3, 2, 2, 8, 1, 8),
                f'0|base|{short_10}|short': totals(6, 4, 10, 4, 2, 6),
            },
        }
        rows = self.screen_run(data)
        self.assertEqual(len(rows), 4)
        selected = {(row[5], row[6], row[7]): row for row in rows}
        self.assertEqual(selected[(long_10, 'long', 'first')][13:16], [2, 4, 2])
        self.assertEqual(selected[(long_10, 'long', 'second')][13:16], [4, 0.5, 0.5])
        self.assertEqual(selected[(long_20, 'long', 'first')][13:16], [2, 0.25, 0.125])
        self.assertEqual(selected[(short_10, 'short', 'first')][13:16], [4, 2.5, 1 / 3])

    def test_new_validation_is_retained_and_cannot_approve_a_sibling_coordination(self):
        config = 'v5_Trend_Micro_tp5_sl3_fx_hash.branch2.base10-0-1'
        run = {
            'symbol': 'BTC-USDT',
            'baseSets': [dict(item(config, 'long', 'a'), coordination='dca')],
            'laneRows': {f'0|base|{config}|long|normal': totals(4, 4, 8, 2, 8, 2)},
        }
        rows = {r[17]: r for r in self.screen_run(run)}
        self.assertEqual(rows['dca'][13:17], [0, None, None, 'review'])
        self.assertEqual(rows['normal'][13:17], [4, 4, 4, 'collect'])

    def test_rejects_mixed_controls_and_periods(self):
        for key, value in [('control','fixed-1.10'),('end',100),('firstClose',50),
                           ('widthGate',12),('gateStages',['base'])]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError,'different replay'):
                self.screen_runs([{'symbol':'BTC-USDT','baseSets':[],'rows':{}},
                                  {'symbol':'ETH-USDT','baseSets':[],'rows':{},key:value}])

    def test_keeps_market_results_separate(self):
        config = 'v5_Trend_Micro_tp5_sl3_fx_hash.branch2.base10-0-1'
        first = {
            'symbol': 'BTC-USDT', 'coord': 'normal', 'plan': 'trail', 'lookbacks': [20],
            'endWindow': 5, 'autoPf': True, 'warmup': 7200, 'split': 14400,
            'baseSets': [item(config, 'long', 'btc')],
            'laneRows': {f'0|base|{config}|long': totals(4, 4, 8, 2, 8, 2)},
        }
        second = {
            **first, 'symbol': 'ETH-USDT', 'baseSets': [item(config, 'long', 'eth')],
            'laneRows': {f'0|base|{config}|long': totals(4, 4, 2, 8, 2, 8)},
        }
        rows = self.screen_runs([first, second])
        self.assertEqual(len(rows), 2)
        self.assertEqual({row[8] for row in rows}, {'BTC-USDT', 'ETH-USDT'})
        self.assertEqual({row[14] for row in rows}, {4, 0.25})

    def test_legacy_rows_are_labeled_as_aggregated_direction(self):
        config = 'v5_Break_Short_tp8_sl4_fx_hash.branch2.base10-0-1'
        run = {
            'symbol': 'ETH-USDT', 'coord': 'normal', 'plan': 'trail', 'lookbacks': [20],
            'endWindow': 5, 'autoPf': True, 'warmup': 7200, 'split': 14400,
            'baseSets': [item(config, 'long', 'a'), item(config, 'short', 'b')],
            'rows': {f'0|base|{config}': totals(9, 5, 15, 5, 12, 6)},
        }
        rows = self.screen_run(run)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][6:9], ['all', 'first', 'ETH-USDT'])
        self.assertEqual(rows[0][9], 2)


if __name__ == '__main__':
    unittest.main()
