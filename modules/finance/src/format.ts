// Amounts are in reais, so they are written the Brazilian way on any system.
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export function formatMoney(cents: number): string {
    return money.format(cents / 100)
}

export function formatPeriod(months: number): string {
    if (months === 1) return 'Monthly'
    if (months === 12) return 'Yearly'
    return `Every ${months} months`
}
