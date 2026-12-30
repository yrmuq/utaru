import { StdioRPC } from './stdio-rpc.mjs'

export class CodexRPC extends StdioRPC {
  constructor(sandbox, profile, options = {}, notify, respond) {
    const { name = 'utaru', title = 'Utaru', project, experimental = false } = options
    const clientInfo = { name, title, version: '1' }
    const args = ['app-server', '--listen', 'stdio://']
    if (project) args.push('-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="on-request"')
    super(sandbox.spawnCli(profile, args, options), { label: 'Codex app-server', notify, respond })
    this.ready = this.request('initialize', { clientInfo,
      capabilities: { experimentalApi: experimental } }, options.initializeTimeout).then(() => this.notify('initialized'))
  }
}
