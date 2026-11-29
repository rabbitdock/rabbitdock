import { Select, SelectContent, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@rabbitdock/ui'
import { useMemo } from 'react'
import type { Settings } from './entries'
import { currencyChoices, formatChoices, SYSTEM_FORMAT } from './money'

interface PreferencesProps {
    settings: Settings
    // The system's format, which the format choice follows until another is chosen.
    systemLocale: string
    onChange(settings: Settings & { currency: string }): void
    // For a place whose heading already says what the choices are, which a screen reader still
    // reads from the labels.
    hideLabels?: boolean
}

// The currency of every amount and the format they are written in, one under the other. The format
// shows once there is a currency to show it with.
export function Preferences({ settings: { currency, locale }, systemLocale, onChange, hideLabels = false }: PreferencesProps) {
    const currencies = useMemo(currencyChoices, [])
    return (
        <div className="fin:grid fin:gap-4">
            <Choice label="Currency" hideLabel={hideLabels} items={currencies} value={currency} placeholder="Choose a currency" onChange={(value) => onChange({ currency: value, locale })} />
            {currency && (
                <Choice
                    label="Number format"
                    hideLabel={hideLabels}
                    items={formatChoices(currency, systemLocale)}
                    value={locale ?? SYSTEM_FORMAT}
                    onChange={(value) => onChange({ currency, locale: value === SYSTEM_FORMAT ? null : value })}
                />
            )}
        </div>
    )
}

interface ChoiceProps {
    label: string
    hideLabel: boolean
    items: { value: string; label: string }[]
    value: string | null
    placeholder?: string
    onChange(value: string): void
}

function Choice({ label, hideLabel, items, value, placeholder, onChange }: ChoiceProps) {
    return (
        <div className="fin:grid fin:gap-2 fin:text-left">
            <Select items={items} value={value} onValueChange={(next) => next !== null && onChange(String(next))}>
                <SelectLabel className={hideLabel ? 'fin:sr-only' : undefined}>{label}</SelectLabel>
                <SelectTrigger className="fin:w-full">
                    <SelectValue placeholder={placeholder} />
                </SelectTrigger>
                <SelectContent>
                    {items.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                            {item.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    )
}
