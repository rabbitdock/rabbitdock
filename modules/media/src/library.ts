// What the page and the backend share about the library, the folder where the videos go, which the
// user chooses and which stays the user's. Media never deletes it or what is in it on its own, not
// when it is uninstalled, its data is imported or another folder is chosen, since only Media's
// data folder and cache folder go with it, see BackendContext in the module contract.
export interface LibrarySettings {
    // The whole path of the folder, or null before one is chosen.
    library: string | null
    // Why Media cannot use the folder, or null when it can or there is none. It may be missing after
    // an import from another computer or when its drive is not connected, or be in the app's own
    // folders, which only imported data could bring and which an uninstall or an import may delete.
    problem: 'missing' | 'appFolder' | null
}