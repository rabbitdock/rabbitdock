# What Media's library rests on

What Windows and Linux do with the paths and the files of Media's library, as far as it was tested,
and what Media does because of that. The tests ran in December 2026 with Node 26 and Electron
45.5.0, on GitHub's runners with Windows Server 2025 and Ubuntu 26.04. Another version, file system,
desktop or network can differ.

## Paths that lead to another computer

Windows signs in to another computer as soon as a program looks at a path there, which tells that
computer who the user is. Asking the system where a path leads is such a look too, so Media has to
decide on a path before anything touches the disk, and the text of a path does not tell where it
leads. These are the calls that reached for the other computer.

| Path | Calls that reach the other computer | Calls that do not |
|---|---|---|
| `\\host\share`, also as `//host/share`, `\/host\share`, `\\?\UNC\host\share`, `\\.\UNC\host\share` or `\\?\GLOBALROOT\Device\Mup\host\share` | `stat`, and `realpath`, which was tested on the first form alone | |
| A drive letter mapped to it | `lstat`, `stat`, `readdir`, `realpath`, `statfs` | Windows' own `GetDriveTypeW` and `QueryDosDeviceW` |
| A link to a folder there | `stat`, `readdir`, `realpath`, and `lstat` of a file behind it | `lstat` and `readlink` of the link, `readdir` of the folder that holds it |
| A link to a file there | `stat`, `realpath` | `lstat`, and `access`, which does not follow it |
| A junction to `\\host\share` | | All of them, which fail with `ENOENT`, also `lstat`, since Windows follows no junction to another computer |

A path of WebDAV, like `\\host@8080\share`, failed at once on the runner, which does not tell
whether it reaches the other computer elsewhere. On Linux a path leads to another computer only
where one is mounted, and a folder that mounts itself, like those of autofs, does so at the first
look into it, which comes from its documentation and was not tested.

So Media looks only at the folders that the user chose on this computer, which it tells by the text
of their paths, see `modules/media/src/backend/chosen-folders.ts`, and follows no link in the place
of a file, see `library-files.ts` there. A folder that was chosen can still lead elsewhere later,
when a drive letter or a link in its path changes, and Media looks at it as before. Where it led
when it was chosen is noted with it, for the operations that will change its files.

## How long a look can wait

Each look at a computer that does not answer waited for 21 seconds in these tests. That is what was
seen there, and not a limit that Windows guarantees. Its version and settings, the network, the
protocol and the other computer, which can also accept the connection and then say nothing, can make
it shorter or longer. Nothing stops a look that has started.

- The check of the files in the background gives each reading ten seconds, and goes on without one
  that takes longer.
- `library()`, in `modules/media/src/backend/index.ts`, looks at the library before each download
  and before a file goes in it, on the only thread of the backend, which answers nothing else until
  the system does. Its looks at a `\\host\share` that does not answer took 21 seconds together,
  since Windows answers at once what comes right after a look that failed, and by a drive letter they
  failed at once the only time they were tried. Should they take longer than the 30 seconds that the
  app gives a call, the app stops the backend, which starts again at the next call, and a download
  that was on its way into the library then waits for another try.

## The system's trash

Media puts no file in the system's trash. On Windows, `shell.trashItem` of Electron can delete a
file for good and still resolve, so that the program cannot tell.

Each file had content of its own, and its SHA-256 was looked for afterwards in its place and in
every trash of the computer. One that was in neither, and whose space the volume had back, was
deleted for good. NTFS, FAT32 and exFAT gave the same results, in volumes of 1 GB whose Recycle Bin
had the capacity that Windows gave it, 101 or 102 MB.

| The file | The call | What became of the file |
|---|---|---|
| Smaller than the capacity, also by only 4 MB | Resolves | In the bin |
| Larger than the capacity, also by only 4 MB | Resolves | Deleted for good |
| Smaller than the capacity, but not than the room left in the bin | Resolves | In the bin, from which the older files are deleted for good |
| Any, with the bin turned off | Rejects | Stays |
| Open in another program | Rejects | Stays |
| Read only | Resolves | In the bin |

These were tested on NTFS alone.

| The file | The call | What became of the file |
|---|---|---|
| Any, with the policy `NoRecycleFiles` | Rejects | Stays |
| With a path of more than 260 characters | Rejects | Stays |
| In a shared folder, by `\\host\share` or by a drive letter mapped to it | Rejects | Stays |
| In a volume mounted in a folder | Resolves | In the bin of that volume |
| A link to a file | Resolves | The link is gone, and the file that it leads to stays |
| Behind a junction to another volume | Resolves | In the bin of the other volume |

The bin does not always make room at once. On NTFS, one of 20 MB kept two files of 12 MB, while of
five only the last one stayed. The capacity is a setting of each user for each volume, and knowing
it would not save the files that are in the bin already.

On Linux, `gio trash`, which Electron runs, put files of 1 MB and 200 MB in the trash of volumes of
512 MB with ext4, FAT32 and exFAT, and one of 1 MB in that of the home folder, and deleted none for
good. The call rejected, and the file stayed, without room on the volume, without permission for its
top folder and without `gio`. KDE's `kioclient`, which Electron runs there, refused every file on
the runner, so what it does with them is not known, and a setting of KDE, `LimitReachedAction`, can
have it delete the oldest or the largest files once its trash is full.

## A folder for deleted files in the library

Media does not delete files yet. These results are for when it does, by moving a file into a folder
of the library.

A rename, which is how `moveNew` moves a file, kept it whole on NTFS, FAT32 and exFAT in Windows,
also when it was larger than the capacity of the Recycle Bin, and on ext4, FAT32 and exFAT in Linux.
A library on another computer was not tested.

The number that the file system gives a file, the `ino` of Node, told in every case whether the file
at the destination is the one that was open since before the move, also once another file had the
name that it left. In Windows, the move gives the file another number on FAT32 and exFAT. So the
file at the destination has to be compared with the open one after the move, and not with a number
noted before.

## Repeating the tests

The tests change the settings of the Recycle Bin and delete files for good, so they need a computer
that can be thrown away, like a runner, and volumes of their own, which `diskpart` makes from
virtual disks on Windows, and `mount -o loop` from images on Linux.

- The capacity of the bin, in megabytes, is `MaxCapacity`, and whether files skip it `NukeOnDelete`,
  in `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{id}`, where the id
  is the one that `mountvol` shows. Each call ran in an Electron started after the change.
- The paths led to addresses of 192.0.2.0/24, which is kept for documentation, so that only a look
  that reaches for the other computer waits. Each look needs an address of its own, since one that
  comes right after another at the same address fails at once.
