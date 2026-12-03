// Directory readers return entries in batches. Keep each browser-supplied path for manifest
// lookup and matching, just as the folder picker does with webkitRelativePath.
export async function droppedFolder(folder: FileSystemDirectoryEntry) {
  const files: File[] = []
  const paths: string[] = []
  async function read(directory: FileSystemDirectoryEntry) {
    const reader = directory.createReader()
    for (;;) {
      const entries = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      )
      if (!entries.length) break
      for (const entry of entries) {
        if (entry.isDirectory) await read(entry as FileSystemDirectoryEntry)
        if (entry.isFile) {
          if (files.length >= 2000) throw new Error('Choose up to 2,000 files at a time.')
          const file = await new Promise<File>((resolve, reject) =>
            (entry as FileSystemFileEntry).file(resolve, reject),
          )
          files.push(file)
          paths.push(entry.fullPath.slice(1))
        }
      }
    }
  }
  await read(folder)
  return { files, paths }
}
