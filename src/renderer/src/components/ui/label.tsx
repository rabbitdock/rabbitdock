import { cn } from 'cn'
import type { ComponentProps } from 'react'

// From shadcn/ui (base-nova style), without the classes that dim it next to a disabled field, which
// need a wrapper the app does not use. A Select takes a SelectLabel instead.
function Label({ className, ...props }: ComponentProps<'label'>) {
    return <label data-slot="label" className={cn('flex items-center gap-2 text-sm leading-none font-medium select-none', className)} {...props} />
}

export { Label }
