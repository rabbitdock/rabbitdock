import { afterEach, describe, expect, it, vi } from 'vitest'
import { amountText, chargeOnOrBefore, isDate, localDate, nextCharge, parseAmount, subscriptionState, type SubscriptionFields } from './subscriptions'

describe('nextCharge', () => {
    it.each([
        ['a charge still to come', '2026-12-05', 'monthly', '2026-11-28', '2026-12-05'],
        ['a charge today', '2026-11-28', 'monthly', '2026-11-28', '2026-11-28'],
        ['a monthly charge later this month', '2026-01-10', 'monthly', '2026-11-05', '2026-11-10'],
        ['a monthly charge that already passed this month', '2026-01-10', 'monthly', '2026-11-28', '2026-12-10'],
        ['a monthly charge across the year', '2025-03-15', 'monthly', '2026-12-20', '2027-01-15'],
        ['a 31st in a 30-day month', '2026-01-31', 'monthly', '2026-11-01', '2026-11-30'],
        ['a 31st in February', '2026-01-31', 'monthly', '2026-02-10', '2026-02-28'],
        ['a 31st back in a long month', '2026-01-31', 'monthly', '2026-03-01', '2026-03-31'],
        ['a yearly charge later this year', '2024-12-01', 'yearly', '2026-11-28', '2026-12-01'],
        ['a yearly charge that already passed this year', '2024-03-01', 'yearly', '2026-11-28', '2027-03-01'],
        ['a 29 February in a common year', '2024-02-29', 'yearly', '2025-01-01', '2025-02-28'],
        ['a 29 February in a leap year', '2024-02-29', 'yearly', '2027-06-01', '2028-02-29'],
        ['a first monthly charge months away', '2027-03-05', 'monthly', '2026-11-28', '2027-03-05'],
        ['a first yearly charge years away', '2029-06-01', 'yearly', '2026-11-28', '2029-06-01'],
    ] as const)('finds %s', (_name, chargeDate, period, today, expected) => {
        expect(nextCharge(chargeDate, period, today)).toBe(expected)
    })

    it.each([
        ['', '2026-11-28'],
        ['garbage', '2026-11-28'],
        ['2026-11', '2026-11-28'],
        ['2026-11-05', ''],
    ])('throws instead of looping on %j and %j', (chargeDate, today) => {
        expect(() => nextCharge(chargeDate, 'monthly', today)).toThrow('Cannot find the next charge')
    })
})

describe('subscriptionState', () => {
    // Subscribed on 25 November, so it charges on the 25th.
    const subscription: SubscriptionFields = {
        name: 'Netflix',
        amount: 4490,
        period: 'monthly',
        chargeDate: '2026-11-25',
        paymentMethod: '',
        canceledOn: null,
    }

    it.each([
        ['an active one by its next charge', null, '2026-12-01', { kind: 'active', next: '2026-12-25' }],
        ['one canceled between charges until the next charge', '2026-12-05', '2026-12-10', { kind: 'ending', endsOn: '2026-12-25' }],
        ['one canceled on a charge day until that day, before its charge', '2026-12-25', '2026-12-20', { kind: 'ending', endsOn: '2026-12-25' }],
        ['one as ended on the day it ends', '2026-12-05', '2026-12-25', { kind: 'ended', endedOn: '2026-12-25' }],
        ['one as ended after it ends', '2026-12-05', '2027-02-01', { kind: 'ended', endedOn: '2026-12-25' }],
        ['one canceled before its first charge until that charge', '2026-11-20', '2026-11-22', { kind: 'ending', endsOn: '2026-11-25' }],
    ] as const)('reports %s', (_name, canceledOn, today, expected) => {
        expect(subscriptionState({ ...subscription, canceledOn }, today)).toEqual(expected)
    })
})

describe('chargeOnOrBefore', () => {
    it.each([
        ['goes back to the last charge before a cancellation', '2026-12-25', 'monthly', '2025-05-10', '2025-04-25'],
        ['keeps a date on the cancellation day', '2026-12-25', 'monthly', '2026-12-25', '2026-12-25'],
        ['keeps a date before the cancellation', '2026-12-25', 'monthly', '2027-01-03', '2026-12-25'],
        ['skips a 30th that stands in for the 31st', '2026-12-31', 'monthly', '2026-12-01', '2026-10-31'],
        ['goes back a year at a time', '2026-12-25', 'yearly', '2025-05-10', '2024-12-25'],
        ['finds a 29 February', '2028-02-29', 'yearly', '2027-03-01', '2024-02-29'],
        ['goes back past the year 1000', '1000-01-31', 'monthly', '1000-01-15', '0999-12-31'],
    ] as const)('%s', (_name, next, period, date, expected) => {
        expect(chargeOnOrBefore(next, period, date)).toBe(expected)
    })

    // A subscription that ended in 2025 gets a new period in the form and stays ended.
    it('keeps a canceled subscription ended when its schedule changes', () => {
        const chargeDate = chargeOnOrBefore('2026-12-25', 'yearly', '2025-05-10')
        const state = subscriptionState({ name: 'Old', amount: 100, period: 'yearly', chargeDate, paymentMethod: '', canceledOn: '2025-05-10' }, '2026-11-28')
        expect(state).toEqual({ kind: 'ended', endedOn: '2025-12-25' })
    })

    it('throws instead of looping on text that is not a date', () => {
        expect(() => chargeOnOrBefore('garbage', 'monthly', '2026-01-01')).toThrow('Cannot find the charge before')
    })
})

describe('parseAmount', () => {
    it.each([
        ['44,90', 4490],
        ['44.90', 4490],
        ['44', 4400],
        ['44,9', 4490],
        ['R$ 44,90', 4490],
        ['1.234,56', 123456],
        ['1.234', 123400],
        ['1234,5', 123450],
        ['0,99', 99],
        ['R$44,90', 4490],
        [' 44,90 ', 4490],
        ['1.000', 100000],
        ['12.345', 1234500],
        ['1.234.567,89', 123456789],
    ])('reads %j as %i cents', (text, cents) => {
        expect(parseAmount(text)).toBe(cents)
    })

    it.each(['', 'abc', '44,901', '1,234.56', '12.34.56', '-5', '44,', '44 90', '1.234.56', '1.234.5', '4R$4'])('refuses %j', (text) => {
        expect(parseAmount(text)).toBeNull()
    })

    it('reads back what amountText writes', () => {
        expect([4490, 99, 100000099].map((cents) => parseAmount(amountText(cents)))).toEqual([4490, 99, 100000099])
    })
})

describe('isDate', () => {
    it('accepts dates that exist', () => {
        expect(['2026-11-28', '2024-02-29', '1999-12-31', '1000-01-01', '9999-12-31'].every(isDate)).toBe(true)
    })

    // Text around a date stays out because of the anchors of the regular expression. Without them,
    // x2026-11-28 and 2026-11-28T00:00 would make toISOString throw instead of returning false.
    it.each([
        '2026-02-29',
        '2026-13-01',
        '2026-00-10',
        '2026-04-31',
        '2026-04-00',
        '0999-12-31',
        '28/11/2026',
        '2026-1-5',
        '2026-11-28T00:00',
        ' 2026-11-28',
        'x2026-11-28',
        '2026-11-28 ',
        '',
        20261128,
        null,
        { toString: () => '2026-11-28' },
    ])('refuses %j', (value) => {
        expect(isDate(value)).toBe(false)
    })
})

// Node applies a new TZ right away. In a zone behind UTC the evening is already the next day in UTC,
// and in a zone ahead of it the minute after midnight is still the day before, so a version that
// reads the UTC date fails one of the two whatever zone the tests run in.
describe('localDate', () => {
    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it.each([
        ['America/Sao_Paulo', '23:59'],
        ['Asia/Tokyo', '00:01'],
    ])("writes the date in the computer's time zone, %s at %s", (zone, time) => {
        vi.stubEnv('TZ', zone)
        const [hour, minute] = time.split(':').map(Number)
        expect(localDate(new Date(2026, 0, 5, hour, minute))).toBe('2026-01-05')
    })
})
