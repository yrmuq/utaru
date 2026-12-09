#!/usr/local/bin/node
process.stdout.write((process.env.UTARU_SSH_SECRET ?? '') + '\n')
