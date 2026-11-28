import './index.css'
import type { ModulePageProps } from '@rabbitdock/contract'
import { Button } from '@rabbitdock/ui'
import { useEffect, useState } from 'react'

interface Greeting {
    message: string
    pid: number
    dataDirExists: boolean
}

// Only proves the paths from a separate build to a page inside the app and from the page to the
// module's backend. The counter uses a hook, which fails when the module and the app run different
// copies of React, and the app's Button, whose classes come from the app's stylesheet. The prefixed
// classes come from the module's own.
export default function HelloPage({ backend }: ModulePageProps) {
    const [clicks, setClicks] = useState(0)
    const [reply, setReply] = useState('')
    const [events, setEvents] = useState(0)

    useEffect(() => backend.on('greeted', () => setEvents((count) => count + 1)), [backend])

    const greet = () =>
        backend.call('greet', 'page').then(
            (result) => {
                const { message, pid, dataDirExists } = result as Greeting
                setReply(`${message} from process ${pid}${dataDirExists ? '' : ', without its data folder'}`)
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
            <p role="status">{reply}</p>
            <p>Events received: {events}</p>
        </section>
    )
}
