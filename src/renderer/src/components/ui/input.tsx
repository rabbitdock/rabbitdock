import { Input as InputPrimitive } from '@base-ui/react/input'
import { cn } from 'cn'
import type { ComponentProps } from 'react'

// From shadcn/ui (base-nova style), adapted like the Button, with the app's border, focus ring and
// 14px text. aria-invalid turns the border red, and the field's message says what is wrong.
function Input({ className, type, ...props }: ComponentProps<'input'>) {
    return (
        <InputPrimitive
            type={type}
            data-slot="input"
            className={cn(
                'h-8 w-full min-w-0 rounded-md border border-border bg-transparent px-2.5 py-1 text-sm transition-colors focus-visible:outline-hidden placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive',
                className,
            )}
            {...props}
        />
    )
}

export { Input }
