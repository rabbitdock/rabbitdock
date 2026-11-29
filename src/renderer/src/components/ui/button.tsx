import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'

// From shadcn/ui (base-nova style), adapted to the app's look with smaller corners, no offset on
// press, color transitions only and the app's focus ring. It keeps only the variants the app uses,
// with ghost as the default, and calls shadcn's default variant primary. The primary button is
// filled with the text color, which keeps the steel blue focus ring visible around it. Outline
// stands out from the ghost buttons around it without the weight of primary, for an action that a
// list repeats on every row, like installing a module.
const buttonVariants = cva(
    "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-transparent text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-hidden select-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    {
        variants: {
            variant: {
                ghost: 'hover:bg-accent',
                outline: 'border-border bg-background hover:bg-accent',
                primary: 'bg-primary text-primary-foreground hover:bg-primary/85',
                destructive: 'bg-destructive/10 text-destructive hover:bg-destructive/20',
            },
            size: {
                default: 'h-8 px-2.5',
                // A square button with only an icon, like the close button of a dialog.
                icon: 'size-8',
            },
        },
        defaultVariants: {
            variant: 'ghost',
            size: 'default',
        },
    },
)

function Button({ className, variant, size, ...props }: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
    return <ButtonPrimitive data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />
}

export { Button, buttonVariants }
