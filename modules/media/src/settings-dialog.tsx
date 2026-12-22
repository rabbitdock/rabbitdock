import { Button, Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@rabbitdock/ui'
import { SettingsIcon } from 'lucide-react'
import { useId, type Ref } from 'react'
import { ToolsSettings, type Tools } from './tools-section'

interface SettingsDialogProps {
    trigger: Ref<HTMLButtonElement>
    open: boolean
    onOpenChange(open: boolean): void
    // The folder chosen, the button that chooses another, and why the last one chosen was refused.
    library: string
    onChangeFolder(): void
    error: string
    tools: Tools
}

// What seldom changes, the library's folder and the tools, behind the button at the top of the page,
// whose name says Media for a screen reader, since the app has settings of its own.
export function SettingsDialog({ trigger, open, onOpenChange, library, onChangeFolder, error, tools }: SettingsDialogProps) {
    const folderId = useId()
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogTrigger ref={trigger} render={<Button aria-label="Media settings" className="med:border-border" />}>
                <SettingsIcon />
                Settings
            </DialogTrigger>
            <DialogContent className="med:sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>Media settings</DialogTitle>
                    <DialogDescription>Where the videos go, and the tools that download them.</DialogDescription>
                </DialogHeader>
                <section aria-labelledby={folderId} className="med:rounded-lg med:border med:border-border">
                    <div className="med:flex med:items-center med:justify-between med:gap-4 med:py-2 med:pr-2 med:pl-4">
                        <h3 id={folderId} className="med:text-sm med:font-semibold">
                            Library folder
                        </h3>
                        <Button onClick={onChangeFolder}>Change folder</Button>
                    </div>
                    <div className="med:grid med:gap-1 med:border-t med:border-border med:px-4 med:py-3 med:text-sm">
                        <p className="med:break-all med:font-medium">{library}</p>
                        <p className="med:text-muted-foreground">Changing the folder leaves the videos in this one where they are.</p>
                        {error && (
                            <p role="alert" className="med:text-destructive">
                                {error}
                            </p>
                        )}
                    </div>
                </section>
                <ToolsSettings tools={tools} />
                <DialogFooter>
                    <DialogClose render={<Button variant="primary" />}>Done</DialogClose>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
