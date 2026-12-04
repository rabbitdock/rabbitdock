import { PencilIcon } from 'lucide-react'
import type { MouseEvent } from 'react'

// The cell at the end of a row that can be edited, as narrow as the pencil, which is a little
// shorter than the text so the rows keep their height, like the eye of the budget.
export const EDIT_CELL = 'fin:w-0 fin:py-1.5 fin:pr-3 fin:pl-0'

// The pencil at the end of a row that can be edited or deleted, always there so that the row says
// so without the pointer over it. It does what the button with the row's name or date does, which
// it clicks, so the keyboard and a screen reader use that button alone, one stop for one action,
// and it gets the focus back when the dialog closes. The dialog asks before deleting anything.
export function EditButton() {
    function click(event: MouseEvent<HTMLButtonElement>) {
        event.currentTarget.closest('tr')?.querySelector<HTMLButtonElement>('[data-edit]')?.click()
    }
    return (
        <button
            type="button"
            tabIndex={-1}
            aria-hidden
            title="Edit or delete"
            className="fin:grid fin:size-7 fin:place-items-center fin:rounded-md fin:text-muted-foreground fin:transition-colors fin:hover:bg-accent fin:hover:text-foreground"
            onClick={click}
        >
            <PencilIcon className="fin:size-4" />
        </button>
    )
}
