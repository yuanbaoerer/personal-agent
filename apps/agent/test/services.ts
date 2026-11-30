import { ActionService } from "../src/actions/service.ts";
import { StateReadService } from "../src/actions/state.ts";
import {
  createDefaultToolRegistry,
  type MockLampTool,
  type ToolRegistry,
} from "../src/actions/tools.ts";
import type { GitHubReadConfig } from "../src/actions/github.ts";
import { PluginCatalog } from "../src/plugins/catalog.ts";
import { createGithubPlugin } from "../src/plugins/github.ts";
import { ExtensionService } from "../src/plugins/service.ts";
import type { BuiltinPlugin } from "../src/plugins/types.ts";
import type { SkillRuntime } from "../src/plugins/skills-contract.ts";
import { Router, StaticRouterModel, type RouterModel } from "../src/coordinator/router.ts";
import { IngressService } from "../src/coordinator/ingress.ts";
import { TaskService } from "../src/coordinator/tasks.ts";
import { EffectDispatcher } from "../src/delivery/effects.ts";
import type { ConversationRecord, OwnerIdentity } from "../src/domain/types.ts";
import { MemoryService } from "../src/personal/memory.ts";
import { ConfirmationService } from "../src/personal/confirmations.ts";
import { PreauthorizationService } from "../src/personal/preauthorizations.ts";
import { SchedulePolicyService } from "../src/personal/schedule-policies.ts";
import { MagpieBudget, type BudgetService, type MagpieConfig } from "../src/observability/magpie.ts";
import { ReminderService, type ReminderTimer } from "../src/personal/reminders.ts";
import { FakeRuntime } from "../src/runtime/fake.ts";
import { noopWake, type WakeScheduler } from "../src/runtime/types.ts";
import { ActionRepository } from "../src/storage/actions.ts";
import { ConfirmationRepository } from "../src/storage/confirmations.ts";
import { PreauthorizationRepository } from "../src/storage/preauthorizations.ts";
import { SchedulePolicyRepository } from "../src/storage/schedule-policies.ts";
import { EffectRepository } from "../src/storage/effects.ts";
import { MemoryRepository, ScheduleRepository } from "../src/storage/personal.ts";
import { ProjectRepository } from "../src/storage/projects.ts";
import { IssueDraftRepository } from "../src/storage/issue-drafts.ts";
import { IssueDraftService } from "../src/personal/issue-drafts.ts";
import { IssueDraftApprovalBridge } from "../src/personal/draft-approval.ts";
import { TaskRepository } from "../src/storage/tasks.ts";
import { UsageRepository } from "../src/storage/usage.ts";
import type { Store } from "../src/storage/store.ts";
import { ProjectService } from "../src/personal/projects.ts";
import { PlanRepository } from "../src/storage/plans.ts";
import { PlanService } from "../src/coordinator/plans.ts";
import { APP_ID, CONVERSATION_ID, OWNER_OPEN_ID, createStore, inbound } from "./helpers.ts";

export interface TestServices {
  store: Store;
  owner: OwnerIdentity;
  conversation: ConversationRecord;
  tasks: TaskRepository;
  actions: ActionRepository;
  effects: EffectRepository;
  schedules: ScheduleRepository;
  memories: MemoryRepository;
  confirmations: ConfirmationRepository;
  preauthorizations: PreauthorizationRepository;
  schedulePolicies: SchedulePolicyRepository;
  projects: ProjectRepository;
  plans: PlanRepository;
  usage: UsageRepository;
  planService: PlanService;
  issueDrafts: IssueDraftService;
  issueDraftApproval?: IssueDraftApprovalBridge;
  runtime: FakeRuntime;
  lamp: MockLampTool;
  tools: ToolRegistry;
  taskService: TaskService;
  actionService: ActionService;
  reminders: ReminderService;
  memory: MemoryService;
  confirmation: ConfirmationService;
  preauthorization: PreauthorizationService;
  schedulePolicy: SchedulePolicyService;
  projectService: ProjectService;
  state: StateReadService;
  budget?: BudgetService;
  catalog: PluginCatalog;
  plugins: ExtensionService;
  skills?: SkillRuntime;
  router: Router;
  ingress: IngressService;
  model: StaticRouterModel;
  effectDispatcher: EffectDispatcher;
  now: () => Date;
}

export function createServices(options: {
  now?: () => Date;
  store?: Store;
  maxActiveWorkers?: number;
  assignmentLeaseMs?: number;
  assignmentMaxLifetimeMs?: number;
  maxTaskAttempts?: number;
  repairRejectedReports?: boolean;
  actionTtlMs?: number;
  model?: StaticRouterModel;
  /** Scripted/capture model that is not the StaticRouterModel facade. */
  routerModel?: RouterModel;
  github?: GitHubReadConfig;
  githubIssueWrite?: { credentialRef: string };
  builtinPlugins?: readonly BuiltinPlugin[];
  skills?: SkillRuntime;
  reminderTimer?: ReminderTimer;
  maxConcurrentTools?: number;
  maxToolCallsPerTask?: number;
  maxScheduleRunsPerDay?: number;
  unattendedBudgetKnown?: boolean;
  budget?: BudgetService;
  magpie?: MagpieConfig;
  wake?: WakeScheduler;
} = {}): TestServices {
  const now = options.now ?? (() => new Date());
  const store = options.store ?? createStore();
  const owner =
    store.findOwner("feishu", APP_ID, OWNER_OPEN_ID) ??
    store.bindOwner({
      channel: "feishu",
      accountId: APP_ID,
      actorId: OWNER_OPEN_ID,
      verifiedAt: now().toISOString(),
    });
  const conversation = store.upsertConversation({
    ownerId: owner.id,
    channel: "feishu",
    accountId: APP_ID,
    platformConversationId: CONVERSATION_ID,
    kind: "p2p",
    createdAt: now().toISOString(),
  });

  const db = store.db;
  const tasks = new TaskRepository(db);
  const actions = new ActionRepository(db);
  const effects = new EffectRepository(db);
  const schedules = new ScheduleRepository(db);
  const memories = new MemoryRepository(db);
  const confirmations = new ConfirmationRepository(db);
  const preauthorizations = new PreauthorizationRepository(db);
  const schedulePolicies = new SchedulePolicyRepository(db);
  const projects = new ProjectRepository(db);
  const issueDrafts = new IssueDraftService({
    store,
    drafts: new IssueDraftRepository(db),
    projects,
    tasks,
    credentials: options.github?.credentials,
    writeCredentialRef: options.githubIssueWrite?.credentialRef,
    now,
  });
  const projectService = new ProjectService({
    projects,
    store,
    now,
    drafts: issueDrafts,
  });
  const state = new StateReadService({
    tasks,
    schedules,
    memories,
    schedulePolicies,
    now,
  });
  const { registry, lamp } = createDefaultToolRegistry(
    store,
    now,
    state,
  );
  const catalog = new PluginCatalog({
    store,
    registry,
    plugins: options.builtinPlugins ?? [createGithubPlugin(options.github)],
    now,
  });
  const plans = new PlanRepository(db);
  const usage = new UsageRepository(db);
  const planService = new PlanService({
    store,
    plans,
    tasks,
    actions,
    capabilities: catalog,
    now,
  });
  const runtime = new FakeRuntime();
  const wake = options.wake ?? noopWake;

  const budget = options.budget ?? (options.magpie === undefined ? undefined : new MagpieBudget(options.magpie));
  const taskService = new TaskService({
    store,
    tasks,
    actions,
    effects,
    runtime,
    wake,
    now,
    budget,
    maxActiveWorkers: options.maxActiveWorkers ?? 2,
    assignmentLeaseMs: options.assignmentLeaseMs,
    assignmentMaxLifetimeMs: options.assignmentMaxLifetimeMs,
    maxTaskAttempts: options.maxTaskAttempts,
    repairRejectedReports: options.repairRejectedReports,
    memories,
    state,
    extensions: catalog,
    capabilities: catalog,
    skills: options.skills,
    verifiedDrafts: issueDrafts,
    usage,
  });
  const preauthorization = new PreauthorizationService({
    store,
    preauthorizations,
    allowedRepos: options.github?.allowedRepos ?? [],
    now,
  });
  const schedulePolicy = new SchedulePolicyService({
    store,
    policies: schedulePolicies,
    tasks: taskService,
    allowedRepos: options.github?.allowedRepos ?? [],
    now,
    maxRunsPerDay: options.maxScheduleRunsPerDay,
    capabilities: catalog,
    unattendedBudgetKnown: options.unattendedBudgetKnown ?? true,
  });
  const actionService = new ActionService({
    store,
    actions,
    effects,
    tools: registry,
    wake,
    now,
    actionTtlMs: options.actionTtlMs,
    maxConcurrentTools: options.maxConcurrentTools,
    maxToolCallsPerTask: options.maxToolCallsPerTask,
    tasks,
    plans,
    preauthorizations: preauthorization,
    schedulePolicies: schedulePolicy,
    onSettled: (taskId) => taskService.onActionSettled(taskId),
    capabilities: catalog,
  });
  taskService.setActionProposer(actionService);
  const issueDraftApproval =
    options.githubIssueWrite === undefined ||
    options.github?.credentials === undefined
      ? undefined
      : new IssueDraftApprovalBridge({
          store,
          drafts: new IssueDraftRepository(db),
          actions,
          projects,
          readTool: registry.get("github.read"),
          draftService: issueDrafts,
          taskService,
          actionService,
          credentials: options.github.credentials,
          capabilities: catalog,
          writeCredentialRef: options.githubIssueWrite.credentialRef,
          now,
        });
  issueDraftApproval?.install();
  const plugins = new ExtensionService({ catalog, actions: actionService });

  const reminders = new ReminderService({
    store,
    schedules,
    wake,
    timer: options.reminderTimer,
    now,
  });
  const memory = new MemoryService({ store, memories, now });
  const confirmation = new ConfirmationService({ store, confirmations, now });
  const model = options.model ?? new StaticRouterModel();
  const activeModel = options.routerModel ?? model;
  const router = new Router({
    store,
    tasks,
    actions,
    effects,
    taskService,
    actionService,
    reminders,
    memory,
    confirmation,
    preauthorization,
    schedulePolicy,
    state,
    budget,
    model: activeModel,
    wake,
    now,
    capabilities: catalog,
    projects,
    plans: planService,
    usage,
    issueDrafts,
    issueDraftApproval,
  });

  const effectDispatcher = new EffectDispatcher({ effects, now, maxAttempts: 20 });
  taskService.install(effectDispatcher);
  actionService.install(effectDispatcher);
  router.install(effectDispatcher);

  const ingress = new IngressService({ store, handler: router, now });

  return {
    store,
    owner,
    conversation,
    tasks,
    actions,
    effects,
    schedules,
    memories,
    confirmations,
    preauthorizations,
    schedulePolicies,
    projects,
    plans,
    usage,
    planService,
    issueDrafts,
    issueDraftApproval,
    runtime,
    lamp,
    tools: registry,
    taskService,
    actionService,
    reminders,
    memory,
    confirmation,
    preauthorization,
    schedulePolicy,
    projectService,
    state,
    budget,
    catalog,
    plugins,
    skills: options.skills,
    router,
    ingress,
    model,
    effectDispatcher,
    now,
  };
}

export async function sendText(
  services: TestServices,
  text: string,
  eventId = `evt_${Math.random().toString(36).slice(2)}`,
): Promise<void> {
  await services.ingress.accept(inbound({ text, platformEventId: eventId }));
  await services.effectDispatcher.drain(200);
}
