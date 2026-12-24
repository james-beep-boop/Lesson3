import JSZip from 'jszip'

/** A Word or PowerPoint file with only the part that is read: its custom properties, as Office has them. */
export async function officeFile(properties: Record<string, string>) {
  const rows = Object.entries(properties).map(
    ([name, value], i) =>
      `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${i + 2}" name="${name}">` +
      `<vt:lpwstr>${value}</vt:lpwstr></property>`,
  )
  const namespaces =
    'xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"'
  const zip = new JSZip()
  zip.file('docProps/custom.xml', `<Properties ${namespaces}>${rows.join('')}</Properties>`)
  return zip.generateAsync({ type: 'nodebuffer' })
}
