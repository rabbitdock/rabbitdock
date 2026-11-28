// This file is .mts so that scripts/install-module.mts can import it with Node, like
// module-manifest.mts.

// The folder in Electron's appData that holds the development profile, which the app uses outside
// a packaged app so that development never reads or changes the installed app's data.
export const DEV_PROFILE_FOLDER = 'RabbitDock Dev'
