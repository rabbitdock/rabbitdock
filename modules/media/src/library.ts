// What the page and the backend share about the library, the folder where the videos go, which the
// user chooses and which stays the user's. Media never deletes it or what is in it on its own, not
// when it is uninstalled, its data is imported or another folder is chosen, since only Media's
// data folder and cache folder go with it, see BackendContext in the module contract.
export interface LibrarySettings {
    // The whole path of the folder, or null before one is chosen.
    library: string | null
    // Whether the folder is there, which it may not be after an import from another computer or
    // when its drive is not connected.
    libraryFound: boolean
}