#!/usr/local/bin/node
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline/promises'

if (process.getuid() !== 0 || !process.stdin.isTTY) {
  console.error('UTR-565: Run docker compose exec utaru utaru-reset-2fa from an interactive administrator terminal.')
  process.exit(1)
}
const prompt = createInterface({ input: process.stdin, output: process.stdout })
const answer = await prompt.question('Disable 2FA and revoke all sessions, device tokens and recovery codes? Type RESET to confirm: ')
prompt.close()
if (answer !== 'RESET') process.exit(1)

const client = createConnection('/run/utaru/admin/reset-2fa.sock')
client.setTimeout(10000, () => client.destroy(new Error('Timeout')))
client.on('connect', () => client.write('RESET'))
client.on('error', () => {
  console.error('UTR-566: Cannot confirm reset. Check the Utaru container and logs.')
  process.exitCode = 1
})
let reply = ''
client.on('data', data => { reply += data })
client.once('end', () => {
  if (reply !== 'OK') {
    console.error('UTR-566: Cannot confirm reset. Check the Utaru container and logs.')
    process.exitCode = 1
    return
  }
  console.log('2FA disabled. Sign in with your existing password and configure 2FA again.')
})
