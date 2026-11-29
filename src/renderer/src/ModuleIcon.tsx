import { BoxIcon } from 'lucide-react'

// A module's icon in the muted text color. Its icon.svg only gives the shape, as a mask, so every
// module's icon matches the app's in both themes. A module without one gets a box. In Windows'
// high contrast mode the background that paints the shape would turn to the page's color, so it
// takes the text's color there instead.
export function ModuleIcon({ url }: { url: string | undefined }) {
    if (!url) return <BoxIcon data-icon="generic" className="size-4 shrink-0 text-muted-foreground" />
    return (
        <span
            aria-hidden
            data-icon="module"
            className="size-4 shrink-0 bg-muted-foreground forced-colors:bg-[CanvasText] forced-colors:forced-color-adjust-none"
            style={{ maskImage: `url("${url}")`, maskSize: 'contain', maskRepeat: 'no-repeat', maskPosition: 'center' }}
        />
    )
}
