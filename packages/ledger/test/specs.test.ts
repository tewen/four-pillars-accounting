// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  prepareEntry, PostingError, computeTax, suggestMatches, subsetSum, jaroWinkler,
  statusAfterPayment, applyPayment, cashBasisSplit, ratableDaily, ratableMonthly, allocateBySSP,
  prospectiveModification, deferredRevenueRollforward, amortize, straightLine, doubleDeclining,
  toFunctional, unrealized, realized, translate, agingBucket, operatingCashFlow,
  parseDateShortcut, evalArithmetic, fiscalYearPeriods, balanceAt, reverseLines, allocate,
} from '../src/index.js';

const s = (d: { toFixed: (n: number) => string }) => d.toFixed(2);

describe('6.1 posting engine', () => {
  it('EUR lines at 1.0837 round per line with no rounding line', () => {
    const lines = prepareEntry([
      { accountId: 'exp1', debit: '33.33', currency: 'EUR', fxRate: '1.0837' },
      { accountId: 'exp2', debit: '33.33', currency: 'EUR', fxRate: '1.0837' },
      { accountId: 'exp3', debit: '33.34', currency: 'EUR', fxRate: '1.0837' },
      { accountId: 'ap', credit: '100.00', currency: 'EUR', fxRate: '1.0837' },
    ], { functionalCurrency: 'USD', roundingAccountId: 'rnd' });
    expect(lines.map((l) => l.baseDebit)).toEqual(['36.12', '36.12', '36.13', '0.00']);
    expect(lines[3].baseCredit).toBe('108.37');
    expect(lines.some((l) => l.isRounding)).toBe(false);
  });
  it('posts a residual to the rounding account', () => {
    const lines = prepareEntry([
      { accountId: 'a', debit: '0.01', currency: 'EUR', fxRate: '1.5' },
      { accountId: 'b', debit: '0.01', currency: 'EUR', fxRate: '1.5' },
      { accountId: 'c', credit: '0.02', currency: 'EUR', fxRate: '1.5' },
    ], { functionalCurrency: 'USD', roundingAccountId: 'rnd' });
    // 0.015 -> 0.02 twice = 0.04 debit vs 0.03 credit
    const rnd = lines.find((l) => l.isRounding)!;
    expect(rnd.baseCredit).toBe('0.01');
  });
  it('rejects unbalanced entries', () => {
    expect(() => prepareEntry([{ accountId: 'a', debit: 10 }, { accountId: 'b', credit: 9 }], { functionalCurrency: 'USD' })).toThrow(PostingError);
  });
  it('rejects a line with both sides or neither', () => {
    expect(() => prepareEntry([{ accountId: 'a', debit: 10, credit: 10 }, { accountId: 'b', credit: 0 }], { functionalCurrency: 'USD' })).toThrow(/exactly one/);
  });
  it('balance at D sums lines dated <= D', () => {
    expect(s(balanceAt([{ date: '2026-01-01', debit: 100, credit: 0 }, { date: '2026-01-05', debit: 0, credit: 40 }, { date: '2026-02-01', debit: 5, credit: 0 }], '2026-01-31'))).toBe('60.00');
  });
  it('reversal swaps sides', () => {
    expect(reverseLines([{ debit: '5', credit: '0', baseDebit: '5', baseCredit: '0' }])[0]).toEqual({ debit: '0', credit: '5', baseDebit: '0', baseCredit: '5' });
  });
});

describe('6.2 bank matching', () => {
  const items = [
    { id: 'i1042', type: 'INVOICE', number: 'INV-1042', contactId: 'acme', contactName: 'Acme Corp', date: '2026-03-08', amount: '1500.00' },
    { id: 'i1050', type: 'INVOICE', number: 'INV-1050', contactId: 'acme', contactName: 'Acme Corp', date: '2026-03-12', amount: '1500.00' },
  ];
  it('scores INV-1042 at 116 and INV-1050 at 96', () => {
    const res = suggestMatches({ date: '2026-03-10', amount: '1500.00', description: 'ACME CORP INV-1042' }, items);
    expect(res[0].items[0].id).toBe('i1042');
    expect(res[0].score).toBe(116);
    expect(res.find((r) => r.items[0].id === 'i1050')!.score).toBe(96);
  });
  it('finds a one-to-many subset for Beta LLC', () => {
    const beta = [
      { id: 'a', type: 'INVOICE', contactId: 'beta', contactName: 'Beta LLC', date: '2026-01-01', amount: '1000.00' },
      { id: 'b', type: 'INVOICE', contactId: 'beta', contactName: 'Beta LLC', date: '2026-01-01', amount: '1250.00' },
      { id: 'c', type: 'INVOICE', contactId: 'beta', contactName: 'Beta LLC', date: '2026-01-01', amount: '900.00' },
    ];
    const res = suggestMatches({ date: '2026-03-10', amount: '2250.00', payee: 'Beta LLC' }, beta);
    expect(res[0].kind).toBe('MULTI');
    expect(res[0].items.map((i) => i.amount).sort()).toEqual(['1000.00', '1250.00']);
    expect(subsetSum(beta, '2250.00')!.map((i) => i.id).sort()).toEqual(['a', 'b']);
  });
  it('drops low scores', () => {
    const res = suggestMatches({ date: '2026-03-10', amount: '1500.00', description: 'unknown' }, [{ ...items[0], date: '2026-02-01', contactName: 'Zed' }]);
    expect(res).toEqual([]);
  });
  it('jaro-winkler sanity', () => {
    expect(jaroWinkler('MARTHA', 'MARHTA')).toBeCloseTo(0.961, 3);
  });
});

describe('6.3 payments, credits, cash basis', () => {
  it('partial payment leaves 500 due', () => {
    const r = statusAfterPayment(1000, 500);
    expect(r.status).toBe('PARTIALLY_PAID');
    expect(s(r.amountDue)).toBe('500.00');
  });
  it('credit note 100 reduces due to 400', () => {
    expect(s(statusAfterPayment(1000, 500, 100).amountDue)).toBe('400.00');
  });
  it('overpayment 1,200 on 1,000 leaves 200 customer credit', () => {
    const r = applyPayment(1200, [1000]);
    expect(s(r.allocations[0])).toBe('1000.00');
    expect(s(r.overpayment)).toBe('200.00');
  });
  it('cash basis: payment 500 -> consulting 300, licenses 200', () => {
    expect(cashBasisSplit([600, 400], 1000, 500).map(s)).toEqual(['300.00', '200.00']);
  });
});

describe('6.4 multi-currency', () => {
  it('invoice, revaluation, realized loss', () => {
    const booked = toFunctional(1000, '1.10');
    expect(s(booked)).toBe('1100.00');
    expect(s(unrealized(1000, booked, '1.12'))).toBe('20.00');
    expect(s(realized(1000, booked, '1.08'))).toBe('-20.00');
  });
});

describe('6.5 ASC 606', () => {
  it('daily ratable 12,000 over 365 days', () => {
    const sch = ratableDaily(12000, '2026-01-15', '2027-01-14');
    expect(s(sch[0].amount)).toBe('558.90');
    expect(s(sch[1].amount)).toBe('920.55');
    expect(s(sch.reduce((a, l) => a.plus(l.amount), sch[0].amount.minus(sch[0].amount)))).toBe('12000.00');
  });
  it('monthly ratable: full months 1,000, partial prorated', () => {
    const sch = ratableMonthly(12000, '2026-01-15', '2027-01-14');
    expect(s(sch[1].amount)).toBe('1000.00');
    expect(s(sch[0].amount)).toBe('548.39');
    expect(s(sch.reduce((a, l) => a.plus(l.amount), sch[0].amount.minus(sch[0].amount)))).toBe('12000.00');
  });
  it('SSP allocation', () => {
    expect(allocateBySSP(11000, [10000, 2000]).map(s)).toEqual(['9166.67', '1833.33']);
  });
  it('prospective modification spreads over remaining 184 days', () => {
    const orig = ratableDaily(12000, '2026-01-15', '2027-01-14');
    const mod = prospectiveModification(orig, 12000, '2026-01-15', '2027-01-14', '2026-07-15', 6000);
    expect(mod.remainingDays).toBe(184);
    const total = mod.schedule.reduce((a, l) => a.plus(l.amount), mod.remaining.minus(mod.remaining));
    expect(s(total)).toBe('18000.00');
  });
  it('rollforward', () => {
    expect(s(deferredRevenueRollforward(0, 12000, 558.9).closing)).toBe('11441.10');
  });
});

describe('6.6 prepaid', () => {
  it('6,000 Mar-Aug leaves 2,000 after June', () => {
    const sch = amortize(6000, '2026-03-01', 6);
    expect(sch.every((l) => l.amount.eq(1000))).toBe(true);
    expect(s(sch.find((l) => l.month === '2026-06')!.remaining)).toBe('2000.00');
  });
});

describe('6.7 depreciation', () => {
  it('straight line 36,000 / 36 = 1,000', () => {
    expect(straightLine(36000, 0, 36).every((v) => v.eq(1000))).toBe(true);
  });
  it('DDB 10,000 over 5 years switches to SL', () => {
    expect(doubleDeclining(10000, 0, 5).map(s)).toEqual(['4000.00', '2400.00', '1440.00', '1080.00', '1080.00']);
  });
  it('DDB never below salvage', () => {
    const d = doubleDeclining(10000, 2000, 5);
    expect(s(d.reduce((a, v) => a.plus(v), d[0].minus(d[0])))).toBe('8000.00');
  });
});

describe('6.8 intercompany and translation', () => {
  it('IC loan at 1.10', () => {
    expect(s(toFunctional(10000, 1).dividedBy('1.10'))).toBe('9090.91');
  });
  it('current-rate translation CTA = 27', () => {
    const t = translate({ assets: 1000, liabilities: 400, equity: [{ amount: 500, historicalRate: '1.05' }], netIncome: 100, closingRate: '1.10', averageRate: '1.08' });
    expect([t.assets, t.liabilities, t.equity, t.netIncome, t.cta].map(s)).toEqual(['1100.00', '440.00', '525.00', '108.00', '27.00']);
  });
});

describe('6.9 statements and aging', () => {
  it('indirect cash flow operating = 67,000', () => {
    expect(s(operatingCashFlow({ netIncome: 50000, nonCash: [5000], assetIncreases: [12000], liabilityIncreases: [4000, 20000] }))).toBe('67000.00');
  });
  it('aging buckets', () => {
    expect(agingBucket('2026-03-31', '2026-03-31')).toBe('current');
    expect(agingBucket('2026-03-01', '2026-03-31')).toBe('d1_30');
    expect(agingBucket('2026-01-31', '2026-03-31')).toBe('d31_60');
    expect(agingBucket('2025-12-01', '2026-03-31')).toBe('d90_plus');
  });
});

describe('6.10 sales tax', () => {
  it('exclusive 199.99 at 8.875% = 17.75', () => {
    expect(s(computeTax('199.99', [{ name: 'NY', rate: '0.08875' }], 'EXCLUSIVE').tax)).toBe('17.75');
  });
  it('inclusive 108.88 -> tax 8.88, net 100.00', () => {
    const r = computeTax('108.88', [{ name: 'NY', rate: '0.08875' }], 'INCLUSIVE');
    expect([s(r.tax), s(r.net)]).toEqual(['8.88', '100.00']);
  });
  it('compound components apply on net plus prior', () => {
    const r = computeTax(100, [{ name: 'A', rate: '0.05' }, { name: 'B', rate: '0.10', isCompound: true }], 'EXCLUSIVE');
    expect(r.components.map((c) => s(c.amount))).toEqual(['5.00', '10.50']);
  });
});

describe('helpers', () => {
  it('fiscal year has 12 monthly periods', () => {
    const p = fiscalYearPeriods(2026, 7);
    expect(p).toHaveLength(12);
    expect(p[0]).toMatchObject({ start: '2026-07-01', end: '2026-07-31' });
    expect(p[11]).toMatchObject({ start: '2027-06-01', end: '2027-06-30' });
  });
  it('date shortcuts', () => {
    const today = '2026-12-18'; // Friday
    expect(parseDateShortcut('t', today)).toBe(today);
    expect(parseDateShortcut('tom', today)).toBe('2026-12-19');
    expect(parseDateShortcut('yes', today)).toBe('2026-12-17');
    expect(parseDateShortcut('+1m', today)).toBe('2027-01-18');
    expect(parseDateShortcut('+2w', today)).toBe('2027-01-01');
    expect(parseDateShortcut('next fri', today)).toBe('2026-12-25');
    expect(parseDateShortcut('*12', today)).toBe('2026-12-12');
  });
  it('arithmetic', () => {
    expect(evalArithmetic('12*3+0.5')).toBe('36.5');
    expect(evalArithmetic('(100-20)/3')).toBe('26.6667');
    expect(evalArithmetic('abc')).toBeNull();
  });
  it('allocate sums exactly', () => {
    expect(allocate(100, [1, 1, 1]).map(s)).toEqual(['33.33', '33.33', '33.34']);
  });
});

describe('6.4 realized FX through the posting engine', () => {
  it('Feb 15 receipt at 1.08: Dr Bank 1,080, Dr Realized FX Loss 20 / Cr AR 1,100', () => {
    const lines = prepareEntry([
      { accountId: 'bank', debit: '1000', currency: 'EUR', fxRate: '1.08' },
      { accountId: 'ar', credit: '1000', currency: 'EUR', fxRate: '1.10' },
    ], { functionalCurrency: 'USD', residualAccountId: 'fx' });
    expect(lines[0].baseDebit).toBe('1080.00');
    expect(lines[1].baseCredit).toBe('1100.00');
    const fx = lines.find((l) => l.accountId === 'fx')!;
    expect(fx.baseDebit).toBe('20.00');
  });
});
