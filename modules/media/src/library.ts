// What the page and the backend share about the library, the folder where the videos go, which the
// user chooses and which stays the user's. Media never deletes it or what is in it on its own, not
// when it is uninstalled, its data is imported or another folder is chosen, since only Media's
// data folder and cache folder go with it, see BackendContext in the module contract.
export interface LibrarySettings {
    // The whole path of the folder, or null before one is chosen. Whether it is there now, LibraryFiles
    // says, since a drive that does not answer would keep the page waiting for its settings.
    library: string | null
}

// An item of the library, one for each download that reached it, also of a video that it has in
// another format. What the site did not say is null, and so is what Media did not note yet when the
// item was downloaded.
export interface LibraryItem {
    id: number
    title: string
    channel: string | null
    kind: 'video' | 'audio' | null
    // In seconds.
    duration: number | null
    // Of a video.
    height: number | null
    // Of its file, in bytes.
    size: number
    // When it was downloaded, as an ISO date and time in UTC.
    downloadedAt: string
    // Where its file went, whether or not it is there now, see LibraryFiles.
    folder: string
    file: string
}

// What Media found of the items' files, see backend/library-files.ts. It never takes an item out of
// the library, which only the user does. An item that this says nothing of has its file in its
// place, or was not looked for yet.
export interface LibraryFiles {
    // The ids of the items whose file is gone from its folder, where others of them still are.
    missing: number[]
    // The ids of the items whose file Media can call neither there nor gone, like one that the system
    // fails to read, or one with a link in its place, which Media does not follow.
    unknown: number[]
    // The folders whose items are out of reach, which says nothing of each of them. An unreachable one
    // does not answer, like on a drive that is not connected. An emptied one answers and holds none of
    // its items, like where a drive was mounted, or where another drive took its letter, so nothing
    // tells whether they are gone. An unchosen one is not looked at before the user chooses it on this
    // computer, like one that imported data brought, see backend/chosen-folders.ts. The library is
    // here also without items, unless it answers.
    folders: { folder: string; state: 'unreachable' | 'emptied' | 'unchosen' }[]
    // The library, when it is among the app's own folders, which only imported data could bring, and
    // which an uninstall or an import may delete, so that Media puts nothing there. Null otherwise.
    appFolder: string | null
}
