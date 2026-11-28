import './index.css'
import type { ModulePageProps } from '@rabbitdock/contract'
import {
    Button,
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
    Input,
    Label,
    Select,
    SelectContent,
    SelectItem,
    SelectLabel,
    SelectTrigger,
    SelectValue,
} from '@rabbitdock/ui'
import { useEffect, useId, useState } from 'react'

const COLORS = [
    { value: 'blue', label: 'Blue' },
    { value: 'green', label: 'Green' },
]

interface Greeting {
    message: string
    pid: number
    greetings: number
}

// Only proves the paths from a separate build to a page inside the app and from the page to the
// module's backend and its database. The counter uses a hook, which fails when the module and the
// app run different copies of React, and the app's Button, whose classes come from the app's
// stylesheet. The prefixed classes come from the module's own. The dialog and the select's list
// render through portals, outside the module's page, and using them checks that Base UI's focus
// handling works from a module. It also shows the system locale the app passes.
export default function HelloPage({ backend, locale }: ModulePageProps) {
    const [clicks, setClicks] = useState(0)
    const [reply, setReply] = useState('')
    const [events, setEvents] = useState(0)
    const nameId = useId()

    useEffect(() => backend.on('greeted', () => setEvents((count) => count + 1)), [backend])

    const greet = () =>
        backend.call('greet', 'page').then(
            (result) => {
                const { message, pid, greetings } = result as Greeting
                setReply(`${message} from process ${pid}, greeting ${greetings}`)
            },
            (error: Error) => setReply(`Failed: ${error.message}`),
        )
    const crash = () => backend.call('crash').catch((error: Error) => setReply(`Failed: ${error.message}`))

    return (
        <section className="hello:grid hello:justify-items-start hello:gap-3 hello:p-6">
            <h2 className="hello:text-lg hello:font-semibold">Hello from a module</h2>
            <Button className="hello:border-border" onClick={() => setClicks(clicks + 1)}>
                Clicked {clicks} times
            </Button>
            <Button onClick={greet}>Ask the backend</Button>
            <Button onClick={crash}>Crash the backend</Button>
            <Dialog>
                <DialogTrigger render={<Button />}>Open a dialog</DialogTrigger>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>A dialog from the app</DialogTitle>
                        <DialogDescription>Its parts render outside the module's page.</DialogDescription>
                    </DialogHeader>
                    <Label htmlFor={nameId}>Name</Label>
                    <Input id={nameId} />
                    <Select items={COLORS}>
                        <SelectLabel>Color</SelectLabel>
                        <SelectTrigger>
                            <SelectValue placeholder="Pick a color" />
                        </SelectTrigger>
                        <SelectContent>
                            {COLORS.map((color) => (
                                <SelectItem key={color.value} value={color.value}>
                                    {color.label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <DialogFooter>
                        <DialogClose render={<Button />}>Done</DialogClose>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <p role="status">{reply}</p>
            <p>Events received: {events}</p>
            <p>Formats for {locale}</p>
        </section>
    )
}
