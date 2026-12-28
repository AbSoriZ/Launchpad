// Keep inherited credentials and Node startup overrides out of worker processes.
export function workerEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) =>
    !/(?:^|_)(?:TOKEN|API_KEY|ACCESS_KEY|SECRET|PRIVATE_KEY|PASSWORD|CREDENTIALS?)(?:_|$)|^(?:NODE_OPTIONS|NODE_PATH|AUTHORIZATION)$/i.test(name)));
}
