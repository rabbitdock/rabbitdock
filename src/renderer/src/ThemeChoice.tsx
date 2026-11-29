import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { MonitorIcon, MoonIcon, SunIcon, type LucideIcon } from 'lucide-react'
import { useId } from 'react'
import type { Theme } from '../../shared/theme'

// Asked for once, like the list of modules, before the shell renders.
export const storedTheme = window.rabbitdock.getTheme()

const CHOICES: { value: Theme; label: string; Icon: LucideIcon }[] = [
    { value: 'system', label: 'System', Icon: MonitorIcon },
    { value: 'light', label: 'Light', Icon: SunIcon },
    { value: 'dark', label: 'Dark', Icon: MoonIcon },
]

// The theme of the whole app, as a group of radio buttons that the arrow keys move through. Each
// button is named by its title, which also shows under the pointer.
export function ThemeChoice({ theme, onChange }: { theme: Theme; onChange(theme: Theme): void }) {
    const labelId = useId()
    return (
        <div className="flex items-center justify-between gap-2">
            <span id={labelId} className="text-sm font-medium">
                Theme
            </span>
            <RadioGroup aria-labelledby={labelId} value={theme} onValueChange={(value) => onChange(value as Theme)} className="flex rounded-md border border-border p-0.5">
                {CHOICES.map(({ value, label, Icon }) => (
                    <Radio.Root
                        key={value}
                        value={value}
                        title={label}
                        nativeButton
                        render={<button type="button" />}
                        className="grid size-7 place-items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden data-checked:bg-selection data-checked:text-foreground"
                    >
                        <Icon className="size-4" />
                    </Radio.Root>
                ))}
            </RadioGroup>
        </div>
    )
}
