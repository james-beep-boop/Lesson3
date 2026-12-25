import type { SupportingFileName } from './supportingFileNames'

export type FileOnDisk = { size: number; hash: string; read: () => Promise<Buffer> }

export type SupportingDocument = { file: string; name: SupportingFileName } & (
  { bytes: Buffer; hash: string } | FileOnDisk
)
