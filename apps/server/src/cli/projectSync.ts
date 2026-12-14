import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ProjectId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { Command, Flag, GlobalFlag } from "effect/cli";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import * as RunningServer from "./runningServer.ts";

class ProjectSyncError extends Schema.TaggedError<ProjectSyncError>()("ProjectSyncError", {
  message: Schema.String,
}) {}

const encodeSyncReceipt = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const projectSyncCommand = Command.make(
  "sync",
  {
    ...projectLocationFlags,
    apply: Flag.Boolean("apply").pipe(
      Flag.withDescription("Register discovered projects and import their provider sessions."),
      Flag.withDefault(false),
    ),
    fullHistory: Flag.Boolean("full-history").pipe(
      Flag.withDescription("Include discoverable sessions older than the native recent window."),
      Flag.withDefault(false),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Write a JSON synchronization receipt."),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("cli.project.sync")(function* (flags) {
    const logLevel = yield* GlobalFlag.LogLevel;
    const config = yield* resolveCliAuthConfig(flags, logLevel, { quietLogs: flags.json });
    yield* Effect.gen(function* () {
      const runtime = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
      if (Option.isNone(runtime)) {
        return yield* new ProjectSyncError({
          message: "Start T3 Code on this host before syncing.",
        });
      }

      const { origin } = runtime.value;
      const client = yield* RunningServer.serverClient(
        origin,
        flags.apply
          ? [AuthOrchestrationReadScope, AuthOrchestrationOperateScope]
          : [AuthOrchestrationReadScope],
        Duration.minutes(30),
      );
      const ticket = yield* client.auth.webSocketTicket({ headers: {} });
      const endpoint = new URL("/ws", origin);
      endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
      endpoint.searchParams.set("wsTicket", Redacted.value(ticket.ticket));
      endpoint.searchParams.set(
        ORCHESTRATION_PROTOCOL_QUERY_PARAM,
        ORCHESTRATION_PROTOCOL_VERSION_TEXT,
      );

      const protocol = yield* Layer.build(
        RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(
          Layer.provide(RpcSerialization.layerJson),
          Layer.provide(Socket.layerWebSocket(endpoint.href, { openTimeout: "10 seconds" })),
          Layer.provide(NodeSocket.layerWebSocketConstructor),
        ),
      );
      const rpc = yield* RpcClient.make(WsRpcGroup, { flatten: true, disableTracing: true }).pipe(
        Effect.provideContext(protocol),
      );
      const scan = yield* rpc(WS_METHODS.agentSessionsScan, {}).pipe(Effect.timeout("3 minutes"));
      if (flags.fullHistory && !scan.fullHistorySupported) {
        return yield* new ProjectSyncError({
          message:
            "The running T3 server does not support importing older history. Update its server or sync the recent window.",
        });
      }
      const random = yield* SecureRandom.SecureRandom;
      const runId = yield* random.uuidV4();
      const snapshot = yield* client.projects.snapshot({ headers: {} });
      const current = snapshot.projects.filter((project) => project.deletedAt === null);
      const byId = new Map(current.map((project) => [project.id, project]));
      const byPath = new Map(
        current.map((project) => [
          normalizeProjectPathForComparison(project.workspaceRoot),
          project,
        ]),
      );
      const receipt = {
        runId,
        mode: flags.apply ? "apply" : "plan",
        scannedAt: scan.scannedAt,
        history: flags.fullHistory ? "discoverable" : "recent",
        scanTruncated: scan.truncated ?? false,
        projectsSeen: scan.candidates.length,
        sessionsSeen: scan.candidates.reduce(
          (count, candidate) => count + candidate.threadCount,
          0,
        ),
        sources: [...new Set(scan.candidates.flatMap((candidate) => candidate.sources))].sort(),
        existing: 0,
        archived: 0,
        changedSinceScan: 0,
        missing: 0,
        registered: 0,
        imported: 0,
        skipped: 0,
        unfinished: 0,
      };

      for (const candidate of scan.candidates) {
        const pathKey = normalizeProjectPathForComparison(candidate.path);
        let project =
          candidate.projectId === undefined ? byPath.get(pathKey) : byId.get(candidate.projectId);
        if (candidate.projectId !== undefined && project === undefined) {
          receipt.changedSinceScan += 1;
          continue;
        }
        if (project?.archivedAt) {
          receipt.archived += 1;
          continue;
        }
        if (project) receipt.existing += 1;
        else receipt.missing += 1;
        if (!flags.apply) continue;

        if (!project) {
          const registration = yield* client.projects
            .mutate({
              headers: {},
              payload: {
                type: "project.create",
                projectId: ProjectId.make(yield* random.uuidV4()),
                commandId: CommandId.make(yield* random.uuidV4()),
                title: candidate.title,
                workspaceRoot: candidate.path,
                createWorkspaceRootIfMissing: false,
              },
            })
            .pipe(Effect.timeout("30 seconds"), Effect.result);
          if (registration._tag === "Failure") {
            receipt.unfinished += 1;
            yield* Console.error(
              `Project registration unverified for ${candidate.path}. Run a fresh scan before retrying.`,
            );
            continue;
          }
          project = registration.success;
          byId.set(project.id, project);
          byPath.set(pathKey, project);
          receipt.registered += 1;
        }

        let finished = false;
        for (let batch = 0; batch < 20; batch += 1) {
          const result = yield* rpc(WS_METHODS.agentSessionsImport, {
            projectId: project.id,
            expectedWorkspaceRoot: project.workspaceRoot,
            ...(flags.fullHistory ? { includeOlder: true } : {}),
          }).pipe(Effect.timeout("3 minutes"), Effect.result);
          if (result._tag === "Failure") {
            yield* Console.error(
              `Session import unverified for project ${project.id}. Run a fresh scan before retrying.`,
            );
            break;
          }
          receipt.imported += result.success.importedCount;
          if (result.success.importedCount === 0) {
            receipt.skipped += result.success.skippedCount;
            finished = true;
            break;
          }
        }
        if (!finished) receipt.unfinished += 1;
      }

      const output = flags.json ? yield* encodeSyncReceipt(receipt) : receipt;
      yield* Console.log(output);
      if (receipt.unfinished > 0) {
        return yield* new ProjectSyncError({
          message: "Some projects did not finish this sync pass. See the receipt.",
        });
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(EnvironmentAuth.layerRuntime.pipe(Layer.provide(ServerConfig.layer(config)))),
    );
  }),
).pipe(
  Command.withDescription("Discover and synchronize projects and local agent session history."),
);
