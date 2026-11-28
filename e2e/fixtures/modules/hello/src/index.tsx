import './index.css'
import { Button } from '@rabbitdock/ui'
import { useState } from 'react'

// Only proves the path from a separate build to a page inside the app. The counter uses a hook,
// which fails when the module and the app run different copies of React, and the app's Button,
// whose classes come from the app's stylesheet. The prefixed classes come from the module's own.
export default function HelloPage() {
    const [clicks, setClicks] = useState(0)
    return (
        <section className="hello:grid hello:justify-items-start hello:gap-3 hello:p-6">
            <h2 className="hello:text-lg hello:font-semibold">Hello from a module</h2>
            <Button className="hello:border-border" onClick={() => setClicks(clicks + 1)}>
                Clicked {clicks} times
            </Button>
        </section>
    )
}
