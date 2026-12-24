import { AppBuildService } from "@/modules/app/app.service";
import { StudioGateService } from "@/modules/app/studio-gate.service";
import { StudioPreviewRuntimeService } from "@/modules/app/studio-preview-runtime.service";
import { StudioPreviewService } from "@/modules/app/studio-preview.service";
import { StudioPublishService } from "@/modules/app/studio-publish.service";
import { StudioRefService } from "@/modules/app/studio-ref.service";
import { StudioSnapshotService } from "@/modules/app/studio-snapshot.service";
import { StudioTurnService } from "@/modules/app/studio-turn.service";

type StudioServices = AppBuildService &
  StudioGateService &
  StudioPreviewRuntimeService &
  StudioPreviewService &
  StudioPublishService &
  StudioRefService &
  StudioSnapshotService &
  StudioTurnService;

/**
 * Wires the real studio services the way Nest does and exposes them as one object.
 * Reads and spies are forwarded to whichever service owns the member.
 */
export function createStudioServices(prisma: never, config: never, quota: never, buildRuntime: never, log: never): StudioServices {
  const refs = new StudioRefService(prisma);
  const runtime = new StudioPreviewRuntimeService(log);
  const snapshots = new StudioSnapshotService(prisma, refs, runtime, log);
  const gates = new StudioGateService();
  const preview = new StudioPreviewService(prisma, config, refs, runtime, snapshots, log);
  const publish = new StudioPublishService(prisma, config, refs, runtime, snapshots, log);
  const turns = new StudioTurnService(prisma, buildRuntime, runtime, snapshots, gates, publish, log);
  const app = new AppBuildService(prisma, config, quota, buildRuntime, refs, runtime, publish, turns, log);
  const services: object[] = [app, preview, publish, turns, snapshots, gates, runtime, refs];
  const ownerOf = (key: PropertyKey) => services.find((service) => key in service) ?? app;
  return new Proxy(app, {
    has: (_target, key) => services.some((service) => key in service),
    get: (_target, key) => Reflect.get(ownerOf(key), key),
    set: (_target, key, value) => Reflect.set(ownerOf(key), key, value),
    getOwnPropertyDescriptor: (_target, key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(ownerOf(key), key);
      return descriptor && { ...descriptor, configurable: true };
    },
    defineProperty: (_target, key, descriptor) => Reflect.defineProperty(ownerOf(key), key, descriptor),
    deleteProperty: (_target, key) => Reflect.deleteProperty(ownerOf(key), key),
  }) as unknown as StudioServices;
}
