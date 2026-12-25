import { request } from 'node:http'
import { readFileSync } from 'node:fs'

const [command, id] = process.argv.slice(2)
let path
let body
switch (command) {
  case 'enrol':
    path = '/enrol'
    body = readFileSync(0)
    break
  case 'issue-code':
    path = '/enrolment-code'
    body = Buffer.from(JSON.stringify({ installationId: id }))
    break
  case 'list':
    path = '/schools'
    break
  case 'remove':
    path = '/remove'
    body = Buffer.from(JSON.stringify({
      installationId: id,
      schoolCode: readFileSync(0, 'utf8').replace(/\r?\n$/, ''),
    }))
    break
  default:
    console.error('Use enrol, issue-code, list or remove.')
    process.exit(2)
}
const { status, text } = await new Promise((resolve, reject) => {
  const call = request({
    socketPath: '/tmp/backup-store-admin.sock',
    path,
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {},
  }, async res => {
    try {
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') })
    } catch (error) {
      reject(error)
    }
  })
  call.on('error', reject)
  call.end(body)
})
if (status >= 400) {
  console.error(`HTTP ${status}. ${JSON.parse(text).error}`)
  process.exit(1)
}
if (command === 'list') {
  console.log('INSTALLATION ID\tSCHOOL\tCODE\tLAST UPLOAD (UTC)\tBYTES\tSTATUS')
  for (const school of JSON.parse(text)) {
    console.log([
      school.installationId, school.schoolName, school.schoolCode,
      school.lastUpload ?? 'never', school.bytes, school.removing ? 'removal pending' : 'enrolled',
    ].join('\t'))
  }
} else if (command === 'remove') {
  console.log('School folder and login removed.')
} else {
  console.log(text)
}
