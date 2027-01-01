/**
 * Hub IPC (docs/architecture/hub.md §4 and §7; contracts/ipc.ts, contracts/open.ts): the singleton
 * server, the client, `run/hub.json`, the `sudocade open` driver and `sudocade status`.
 *
 * Module map:
 * - `endpoint.ts`   connecting to the Unix socket / named pipe, ConnectFailure mapping
 * - `hub-info.ts`   `run/hub.json` and the token (create, constant-time compare, read, remove)
 * - `bind.ts`       binding the endpoint: bind-is-the-lock, stale sockets under a bind lock
 * - `server.ts`     `startHubServer`: the protocol, limits, subscriptions, close (types: server-types.ts)
 * - `client.ts`     `connectHub`, `HubConnection`, `requestAuthorized`, `callHub`
 * - `launch.ts`     `sudocade hub` arguments, the hub window spec, the inline run
 * - `open-flow.ts`  `runOpenFlow`: performs the effects of `openTransition`
 * - `status.ts`     `collectStatus`, `formatStatus`
 */

export { connectChecked, connectEndpoint, connectFailureOf, endpointDirFailure, type EndpointConnect } from './endpoint.js';
export { createHubToken, readHubInfo, removeHubInfo, tokensEqual, writeHubInfo } from './hub-info.js';
export {
  HUB_SERVER_LIMITS,
  HubOpError,
  startHubServer,
  type HubRequestHandler,
  type HubServer,
  type HubServerLimits,
  type HubServerOptions,
  type HubServerStart,
  type OpRequest,
  type RequestInfo,
  type ServerLogLevel,
} from './server.js';
export {
  callHub,
  connectHub,
  connectHubAt,
  hubInfoEndpoint,
  requestAuthorized,
  wrapSocket,
  type AuthorizedRequest,
  type AuthorizedRequestOptions,
  type CallHubOptions,
  type HubCall,
  type HubConnect,
  type HubConnection,
  type RequestFailureCode,
  type RequestOptions,
  type RequestOutcome,
} from './client.js';
export { hubArgsFor, hubCommand, hubHomeEnv, hubWindowSpec, installHubLauncher, runInline, type HubWindowOpener, type InlineProcess, type LaunchContext } from './launch.js';
export { runOpenFlow, type OpenFlowDeps, type WindowOpened } from './open-flow.js';
export { collectStatus, countsLine, formatAge, formatStatus, wantsUnicode, type StatusDeps, type StatusOutcome } from './status.js';
