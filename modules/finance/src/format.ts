export function formatPeriod(months: number): string {
    if (months === 1) return 'Monthly'
    if (months === 12) return 'Yearly'
    return `Every ${months} months`
}
