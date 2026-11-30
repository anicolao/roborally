import { captureDeploymentCells } from './capture-deployment';
import { cloneScenario, type ScenarioState } from './scenario-state';
import type { BoardCell, BoardElement, Direction } from './course-manifest';
import type { CompiledCourse } from './course-geometry';
import { compilePlayableCourse, playableCourse } from './playable-courses';
import { PROGRAM_CARDS, type ProgramAction, type ProgramCard } from './program-manifest';
import { OPTION_CARDS_BY_ID, type OptionCardId } from './option-manifest';
import {
  cloneOptionDeck,
  createOptionDeck,
  discardOwnedOption,
  drawOption,
  optionPlanFor,
  type OptionDeckState,
  type OptionTurnPlan,
  type OwnedOption
} from './options';
import { recompileDecisionId, type ProgrammingState } from './programming';
import { createPrng, RACE_REDUCER_VERSION, type PlayableCourseId, type RaceSetup } from './setup';
import { applyOptionEffect } from './option-effects';
import { scenarioResolutionRules, type ScenarioResolutionRules } from './course-rules';

export type RobotBoardStatus = 'active' | 'destroyed' | 'eliminated';
export type RegisterNumber = 1 | 2 | 3 | 4 | 5;

export interface LockedRegisterState {
  register: RegisterNumber;
  cardId: ProgramCard['id'];
  pairedCardId?: ProgramCard['id'] | null;
}

export interface RaceRobotPosition {
  uid: string;
  ownerUid?: string;
  role?: 'racer' | 'blocker';
  homeBoardId?: string;
  carriedFlag?: number;
  droppedFlag?: { number: number; x: number; y: number };
  captured?: boolean;
  capturePushedByUid?: string;
  teamId?: string;
  reentryDelay?: boolean;
  reentryWaitTurns?: number;
  isSuperbot?: boolean;
  lastAggressorUid?: string;
  name: string;
  robotId: string;
  x: number;
  y: number;
  facing: Direction;
  archive: { x: number; y: number };
  archiveFlag?: number;
  lives: number;
  damage: number;
  lockedRegisters: LockedRegisterState[];
  touchedFlags: number[];
  nextFlag: number | null;
  pendingOptionDraws: number;
  options: OwnedOption[];
  poweredDown: boolean;
  powerDownNextTurn: boolean;
  status: RobotBoardStatus;
  destructionOrder: number | null;
  optionLossPending: boolean;
  superiorArchivePending: boolean;
}

export type ResolutionTraceKind =
  | 'reveal'
  | 'move'
  | 'rotate'
  | 'blocked-wall'
  | 'pushed'
  | 'push-blocked-wall'
  | 'destroyed-pit'
  | 'destroyed-edge'
  | 'option-loss'
  | 'life-lost'
  | 'eliminated'
  | 'reentry-required'
  | 'reentered'
  | 'express-conveyor'
  | 'conveyor'
  | 'conveyor-conflict'
  | 'pusher'
  | 'pusher-blocked'
  | 'gear'
  | 'board-laser'
  | 'robot-laser'
  | 'option-decision-required'
  | 'option-decision-resolved'
  | 'damage-choice-required'
  | 'damage-choice-resolved'
  | 'damage'
  | 'option-damage-prevented'
  | 'option-effect'
  | 'destroyed-damage'
  | 'flag-touched'
  | 'archive-updated'
  | 'repair'
  | 'register-unlocked'
  | 'option-drawn'
  | 'winner';

export interface ResolutionTraceEntry {
  id: string;
  register: number;
  actorUid: string;
  cardId: ProgramCard['id'] | null;
  priority: number | null;
  kind: ResolutionTraceKind;
  text: string;
}

export interface RobotLaserBeam {
  id: string;
  sourceUid: string;
  targetUid: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  beamCount: 1 | 2 | 4;
}

export interface OptionDecision {
  decisionId: string;
  uid: string;
  choiceId: string;
}

export interface OptionDecisionChoice {
  id: string;
  label: string;
  description: string;
  cardId?: OptionCardId;
}

export interface PendingOptionDecision {
  decisionId: string;
  uid: string;
  cardId: OptionCardId | null;
  timing:
    | 'before-register'
    | 'damage'
    | 'programming'
    | 'program-movement'
    | 'robot-lasers';
  register: RegisterNumber;
  heading: string;
  prompt: string;
  tabletopPrompt: string;
  choices: OptionDecisionChoice[];
}

export interface ProgramPlaybackFrame {
  scenario?: ScenarioState;
  register: RegisterNumber;
  stage:
    | 'program-card'
    | 'express-conveyors'
    | 'conveyors'
    | 'pushers'
    | 'gears'
    | 'lasers'
    | 'laser-damage'
    | 'checkpoints';
  actorUid: string | null;
  cardId: ProgramCard['id'] | null;
  robots: RaceRobotPosition[];
  trace: ResolutionTraceEntry[];
  laserBeams?: RobotLaserBeam[];
}

export interface ProgramPlayback {
  initialRobots: RaceRobotPosition[];
  frames: ProgramPlaybackFrame[];
}

export interface ReentryChoice {
  x: number;
  y: number;
  facing: Direction;
  poweredDown?: boolean;
}

export interface ProgramResolution {
  legacyFactoryLayout?: boolean;
  scenario?: ScenarioState;
  initialScenario?: ScenarioState;
  courseId?: PlayableCourseId;
  turnNumber: number;
  phase:
    | 'awaiting-option-decision'
    | 'awaiting-option'
    | 'awaiting-reentry'
    | 'turn-complete'
    | 'race-finished';
  robots: RaceRobotPosition[];
  trace: ResolutionTraceEntry[];
  optionDeck: OptionDeckState;
  nextOptionChoiceUid: string | null;
  pendingOptionDecision?: PendingOptionDecision | null;
  nextReentryUid: string | null;
  winnerUids: string[];
  runnersUpUids: string[];
  summary: RaceSummary | null;
  playback: ProgramPlayback;
  /** Immutable turn-start deck used when persisted execution choices replay the turn. */
  initialOptionDeck?: OptionDeckState;
}

export interface RaceSummary {
  winnerUids: readonly string[];
  runnersUpUids: readonly string[];
  standings: readonly {
    uid: string;
    touchedFlags: readonly number[];
    lives: number;
    damage: number;
    status: RobotBoardStatus;
  }[];
}

const directionOrder: Direction[] = ['north', 'east', 'south', 'west'];
const steps: Record<Direction, readonly [number, number]> = {
  north: [0, -1],
  east: [1, 0],
  south: [0, 1],
  west: [-1, 0]
};
const opposite: Record<Direction, Direction> = {
  north: 'south',
  east: 'west',
  south: 'north',
  west: 'east'
};

function rotate(facing: Direction, quarterTurns: number): Direction {
  return directionOrder[
    (directionOrder.indexOf(facing) + quarterTurns + directionOrder.length) %
      directionOrder.length
  ];
}

const defaultCourse = compilePlayableCourse('risky-exchange');
const defaultCourseCells: BoardCell[] = [...defaultCourse.cells.values()];

function resolutionCourse(resolution: Pick<ProgramResolution, 'courseId' | 'scenario' | 'legacyFactoryLayout'>): CompiledCourse {
  return compilePlayableCourse(resolution.courseId ?? 'risky-exchange', resolution.scenario, resolution.legacyFactoryLayout);
}

export function movementBlockedByWall(
  x: number,
  y: number,
  direction: Direction,
  course: CompiledCourse = defaultCourse,
  rules: ScenarioResolutionRules = scenarioResolutionRules(course.course),
  optionDeck?: OptionDeckState
): boolean {
  const [dx, dy] = steps[direction];
  return (
    course.walls.has(`${x},${y},${direction}`) ||
    course.walls.has(`${x + dx},${y + dy},${opposite[direction]}`)
  );
}

export function courseContains(
  x: number,
  y: number,
  course: CompiledCourse = defaultCourse
): boolean {
  return course.cells.has(`${x},${y}`);
}

export function courseHasPit(
  x: number,
  y: number,
  course: CompiledCourse = defaultCourse
): boolean {
  return course.cells
    .get(`${x},${y}`)
    ?.elements.some(({ kind }) => kind === 'pit') ?? false;
}

function movementDistance(action: ProgramAction): number {
  if (action === 'move-1') return 1;
  if (action === 'move-2') return 2;
  if (action === 'move-3') return 3;
  if (action === 'back-up') return -1;
  return 0;
}

function nextTraceId(trace: readonly ResolutionTraceEntry[], register: number) {
  return `r${register}-${String(trace.length + 1).padStart(3, '0')}`;
}

function addTrace(
  trace: ResolutionTraceEntry[],
  register: number,
  actorUid: string,
  card: ProgramCard | null,
  kind: ResolutionTraceKind,
  text: string
) {
  trace.push({
    id: nextTraceId(trace, register),
    register,
    actorUid,
    cardId: card?.id ?? null,
    priority: card?.priority ?? null,
    kind,
    text
  });
}

function activeRobotAt(
  robots: readonly RaceRobotPosition[],
  x: number,
  y: number,
  excludingUid?: string
) {
  return robots.find(
    (robot) =>
      robot.status === 'active' &&
      robot.uid !== excludingUid &&
      robot.x === x &&
      robot.y === y
  );
}

function destroyRobot(
  robots: RaceRobotPosition[],
  robot: RaceRobotPosition,
  hazard: 'pit' | 'edge' | 'damage',
  register: number,
  card: ProgramCard | null,
  trace: ResolutionTraceEntry[]
) {
  if (robot.status !== 'active') return;
  robot.destructionOrder =
    Math.max(0, ...robots.map(({ destructionOrder }) => destructionOrder ?? 0)) + 1;
  robot.lives -= 1;
  robot.damage = 0;
  robot.lockedRegisters = [];
  robot.optionLossPending = robot.options.length > 0;
  robot.superiorArchivePending =
    robot.superiorArchivePending ||
    robot.options.some(({ cardId }) => cardId === 'superior-archive-copy');
  if (robot.carriedFlag) {
    robot.droppedFlag = { number: robot.carriedFlag, x: robot.x, y: robot.y };
    delete robot.carriedFlag;
  }
  robot.status = robot.lives > 0 ? 'destroyed' : 'eliminated';
  if (robot.reentryDelay) robot.reentryWaitTurns = 1;
  if (robot.isSuperbot && robot.lastAggressorUid) {
    const successor = robots.find(({ uid }) => uid === robot.lastAggressorUid);
    if (successor) {
      robot.isSuperbot = false;
      successor.isSuperbot = true;
      addTrace(trace, register, successor.uid, card, 'option-effect', `${successor.name} became the SuperBot.`);
    }
  }
  addTrace(
    trace,
    register,
    robot.uid,
    card,
    hazard === 'pit'
      ? 'destroyed-pit'
      : hazard === 'edge'
        ? 'destroyed-edge'
        : 'destroyed-damage',
    `${robot.name} was destroyed ${
      hazard === 'pit' ? 'by a pit' : hazard === 'edge' ? 'off course' : 'by tenth damage'
    } ` +
      `as destruction ${robot.destructionOrder}.`
  );
  if (robot.options.length === 0) {
    addTrace(
      trace,
      register,
      robot.uid,
      card,
      'option-loss',
      `${robot.name} owned no Option card, so destruction caused no Option loss.`
    );
  }
  addTrace(
    trace,
    register,
    robot.uid,
    card,
    'life-lost',
    `${robot.name} lost one Life and has ${robot.lives} remaining.`
  );
  if (robot.status === 'eliminated') {
    addTrace(
      trace,
      register,
      robot.uid,
      card,
      'eliminated',
      `${robot.name} lost the last Life and is permanently eliminated.`
    );
  }
}

interface TranslationResult {
  moved: boolean;
  actorDestroyed: boolean;
  pendingOptionDecision?: PendingOptionDecision;
}

function translateOneCell(
  robots: RaceRobotPosition[],
  actor: RaceRobotPosition,
  direction: Direction,
  stepNumber: number,
  register: number,
  card: ProgramCard | null,
  trace: ResolutionTraceEntry[],
  source: 'program' | 'pusher' | 'weapon' = 'program',
  course: CompiledCourse = defaultCourse,
  programming?: ProgrammingState,
  optionDeck?: OptionDeckState,
  optionDecisions: Readonly<Record<string, OptionDecision>> = {}
): TranslationResult {
  const chain: RaceRobotPosition[] = [actor];
  let cursor = actor;
  while (true) {
    if (movementBlockedByWall(cursor.x, cursor.y, direction, course)) {
      addTrace(
        trace,
        register,
        actor.uid,
        card,
        source === 'pusher'
          ? 'pusher-blocked'
          : chain.length === 1
            ? 'blocked-wall'
            : 'push-blocked-wall',
        source === 'pusher'
          ? `The register ${register} pusher under ${actor.name} was blocked by a wall.`
          : chain.length === 1
          ? `${actor.name} stopped at (${actor.x},${actor.y}); a wall blocks ${direction}.`
          : `${actor.name}'s ${chain.length - 1}-robot push was cancelled; ` +
              `a wall blocks ${cursor.name} to the ${direction}.`
      );
      return { moved: false, actorDestroyed: false };
    }
    const [dx, dy] = steps[direction];
    const occupant = activeRobotAt(robots, cursor.x + dx, cursor.y + dy);
    if (!occupant) break;
    if (
      chain.length === 1 &&
      source === 'program' &&
      programming &&
      actor.options.some(({ cardId }) => cardId === 'ramming-gear')
    ) {
      const pendingOptionDecision = resolveOptionDamage(
        robots,
        occupant,
        register,
        trace,
        programming,
        optionDeck,
        optionDecisions,
        `r${register}-program-${actor.uid}-ramming-gear-step-${stepNumber}-${occupant.uid}`,
        'Ramming Gear damage'
      );
      if (pendingOptionDecision) {
        return { moved: false, actorDestroyed: false, pendingOptionDecision };
      }
      addTrace(
        trace,
        register,
        actor.uid,
        card,
        'option-effect',
        `${actor.name}'s ramming gear hit ${occupant.name} for one damage.`
      );
      if (occupant.status !== 'active') continue;
    }
    chain.push(occupant);
    cursor = occupant;
  }

  const [dx, dy] = steps[direction];
  for (let index = 1; index < chain.length; index += 1) {
    const pushed = chain[index];
    const pusher = chain[index - 1];
    if (pushed.homeBoardId) {
      if (pusher.teamId !== pushed.teamId && course.cells.get(`${pusher.x},${pusher.y}`)?.boardInstanceId === pusher.homeBoardId) pushed.capturePushedByUid = pusher.uid;
      if (pushed.carriedFlag && course.cells.get(`${pushed.x},${pushed.y}`)?.boardInstanceId !== pushed.homeBoardId) {
        pushed.droppedFlag = { number: pushed.carriedFlag, x: pushed.x, y: pushed.y };
        delete pushed.carriedFlag;
        addTrace(trace, register, pushed.uid, card, 'flag-touched', `${pushed.name} dropped the flag when pushed on enemy turf.`);
      }
    }
    if (chain[index].isSuperbot !== undefined) chain[index].lastAggressorUid = chain[index - 1].uid;
  }
  for (const moving of [...chain].reverse()) {
    const nextX = moving.x + dx;
    const nextY = moving.y + dy;
    if (!courseContains(nextX, nextY, course)) {
      destroyRobot(robots, moving, 'edge', register, card, trace);
      continue;
    }
    if (courseHasPit(nextX, nextY, course)) {
      destroyRobot(robots, moving, 'pit', register, card, trace);
      continue;
    }
    moving.x = nextX;
    moving.y = nextY;
    addTrace(
      trace,
      register,
      moving.uid,
      card,
      moving.uid === actor.uid
        ? source === 'pusher'
          ? 'pusher'
          : source === 'weapon'
            ? 'pushed'
            : 'move'
        : 'pushed',
      moving.uid === actor.uid && source === 'pusher'
        ? `${moving.name} was moved ${direction} by a register ${register} pusher to ` +
          `(${moving.x},${moving.y}).`
        : moving.uid === actor.uid && source === 'weapon'
          ? `${moving.name} was pushed ${direction} by an Option weapon to ` +
            `(${moving.x},${moving.y}).`
        : moving.uid === actor.uid
        ? `${moving.name} completed step ${stepNumber} at (${moving.x},${moving.y}) ` +
            `facing ${moving.facing}.`
        : `${moving.name} was pushed ${direction} to (${moving.x},${moving.y}).`
    );
  }
  return { moved: true, actorDestroyed: actor.status !== 'active' };
}

export function applyProgramCard(
  robots: RaceRobotPosition[],
  actorUid: string,
  card: ProgramCard,
  register: number,
  trace: ResolutionTraceEntry[],
  optionPlan?: OptionTurnPlan,
  course: CompiledCourse = defaultCourse,
  optionDecisions: Readonly<Record<string, OptionDecision>> = {},
  programming?: ProgrammingState,
  optionDeck?: OptionDeckState
): PendingOptionDecision | null {
  const robot = robots.find(({ uid }) => uid === actorUid);
  if (!robot || robot.status !== 'active' || robot.poweredDown) return null;
  addTrace(
    trace,
    register,
    actorUid,
    card,
    'reveal',
    `${robot.name} revealed ${card.action} at priority ${card.priority}.`
  );

  const rotation =
    card.action === 'rotate-right'
      ? 1
      : card.action === 'rotate-left'
        ? -1
        : card.action === 'u-turn'
          ? 2
          : 0;
  if (rotation) {
    const before = robot.facing;
    robot.facing = rotate(robot.facing, rotation);
    addTrace(
      trace,
      register,
      actorUid,
      card,
      'rotate',
      `${robot.name} rotated from ${before} to ${robot.facing}.`
    );
    return null;
  }

  let signedDistance = movementDistance(card.action);
  let direction = signedDistance < 0 ? opposite[robot.facing] : robot.facing;
  let rotationAfterMovement: -1 | 1 | 2 | undefined;
  if (
    card.action === 'move-1' &&
    robot.options.some(({ cardId }) => cardId === 'brakes')
  ) {
    const decisionId = `r${register}-program-${robot.uid}-brakes`;
    const decision = optionDecisions[decisionId];
    if (!decision || decision.uid !== robot.uid || !['use', 'decline'].includes(decision.choiceId)) {
      addTrace(
        trace,
        register,
        robot.uid,
        card,
        'option-decision-required',
        `${robot.name} must decide whether to use brakes for this Move 1.`
      );
      return {
        decisionId,
        uid: robot.uid,
        cardId: 'brakes',
        timing: 'program-movement',
        register: register as RegisterNumber,
        heading: 'Use Brakes?',
        prompt: `${robot.name} is about to execute Move 1. It may move zero spaces instead.`,
        tabletopPrompt: 'Use Brakes or execute Move 1 normally',
        choices: [
          {
            id: 'use',
            label: 'Use Brakes',
            description: 'Move zero spaces at this card’s printed priority.',
            cardId: 'brakes'
          },
          {
            id: 'decline',
            label: 'Move normally',
            description: 'Execute Move 1 normally.'
          }
        ]
      };
    }
    if (decision.choiceId === 'use') {
      signedDistance = 0;
      addTrace(
        trace,
        register,
        robot.uid,
        card,
        'option-effect',
        `${robot.name} used brakes and moved zero spaces.`
      );
    }
  }
  if (
    card.action === 'move-3' &&
    robot.options.some(({ cardId }) => cardId === 'fourth-gear')
  ) {
    const decisionId = `r${register}-program-${robot.uid}-fourth-gear`;
    const decision = optionDecisions[decisionId];
    if (!decision || decision.uid !== robot.uid || !['use', 'decline'].includes(decision.choiceId)) {
      addTrace(
        trace,
        register,
        robot.uid,
        card,
        'option-decision-required',
        `${robot.name} must decide whether to use fourth gear for this Move 3.`
      );
      return {
        decisionId,
        uid: robot.uid,
        cardId: 'fourth-gear',
        timing: 'program-movement',
        register: register as RegisterNumber,
        heading: 'Use Fourth Gear?',
        prompt: `${robot.name} is about to execute Move 3. It may move four spaces instead.`,
        tabletopPrompt: 'Use Fourth Gear or execute Move 3 normally',
        choices: [
          {
            id: 'use',
            label: 'Use Fourth Gear',
            description: 'Move four spaces at this card’s printed priority.',
            cardId: 'fourth-gear'
          },
          {
            id: 'decline',
            label: 'Move normally',
            description: 'Execute Move 3 normally.'
          }
        ]
      };
    }
    if (decision.choiceId === 'use') {
      signedDistance = 4;
      addTrace(
        trace,
        register,
        robot.uid,
        card,
        'option-effect',
        `${robot.name} used fourth gear and will move four spaces.`
      );
    }
  }
  if (
    card.action === 'back-up' &&
    robot.options.some(({ cardId }) => cardId === 'reverse-gears')
  ) {
    const decisionId = `r${register}-program-${robot.uid}-reverse-gears`;
    const decision = optionDecisions[decisionId];
    if (!decision || decision.uid !== robot.uid || !['use', 'decline'].includes(decision.choiceId)) {
      addTrace(
        trace,
        register,
        robot.uid,
        card,
        'option-decision-required',
        `${robot.name} must decide whether to use reverse gears for this Back Up.`
      );
      return {
        decisionId,
        uid: robot.uid,
        cardId: 'reverse-gears',
        timing: 'program-movement',
        register: register as RegisterNumber,
        heading: 'Use Reverse Gears?',
        prompt: `${robot.name} is about to execute Back Up. It may move backward two spaces instead.`,
        tabletopPrompt: 'Use Reverse Gears or execute Back Up normally',
        choices: [
          {
            id: 'use',
            label: 'Use Reverse Gears',
            description: 'Move backward two spaces at this card’s printed priority.',
            cardId: 'reverse-gears'
          },
          {
            id: 'decline',
            label: 'Move normally',
            description: 'Execute Back Up normally.'
          }
        ]
      };
    }
    if (decision.choiceId === 'use') {
      signedDistance = -2;
      direction = opposite[robot.facing];
      addTrace(
        trace,
        register,
        robot.uid,
        card,
        'option-effect',
        `${robot.name} used reverse gears and will move backward two spaces.`
      );
    }
  }
  const programmingPlayer = programming?.players.find(({ uid }) => uid === robot.uid);
  const pairedCardIds = new Set(
    Object.values(optionDecisions).flatMap((decision) =>
      decision.uid === robot.uid &&
      decision.choiceId.startsWith('pair:') &&
      !decision.decisionId.startsWith(`r${register}-program-${robot.uid}-`)
        ? [decision.choiceId.slice('pair:'.length)]
        : []
    )
  );
  const availableRotations = (programmingPlayer?.unusedCardIds ?? []).flatMap(
    (cardId) => {
      const pairedCard = PROGRAM_CARDS.find(({ id }) => id === cardId);
      return pairedCard &&
        ['rotate-left', 'rotate-right', 'u-turn'].includes(pairedCard.action) &&
        !pairedCardIds.has(cardId)
        ? [pairedCard]
        : [];
    }
  );
  if (
    card.action === 'move-1' &&
    signedDistance === 1 &&
    robot.options.some(({ cardId }) => cardId === 'crab-legs')
  ) {
    const crabRotations = availableRotations.filter(
      ({ action }) => action === 'rotate-left' || action === 'rotate-right'
    );
    if (crabRotations.length > 0) {
      const decisionId = `r${register}-program-${robot.uid}-crab-legs`;
      const decision = optionDecisions[decisionId];
      const validChoiceIds = new Set([
        'decline',
        ...crabRotations.map(({ id }) => `pair:${id}`)
      ]);
      if (
        !decision ||
        decision.uid !== robot.uid ||
        !validChoiceIds.has(decision.choiceId)
      ) {
        addTrace(
          trace,
          register,
          robot.uid,
          card,
          'option-decision-required',
          `${robot.name} must decide whether to pair Move 1 with Crab Legs.`
        );
        return {
          decisionId,
          uid: robot.uid,
          cardId: 'crab-legs',
          timing: 'program-movement',
          register: register as RegisterNumber,
          heading: 'Use Crab Legs?',
          prompt: 'Pair an unused Rotate Left or Rotate Right to sidestep without rotating?',
          tabletopPrompt: 'Use Crab Legs for this Move 1',
          choices: [
            ...crabRotations.map((pairedCard) => ({
              id: `pair:${pairedCard.id}`,
              label: `Sidestep ${pairedCard.action === 'rotate-left' ? 'left' : 'right'}`,
              description: `Pair the unused ${pairedCard.action} ${pairedCard.priority} card.`,
              cardId: 'crab-legs' as const
            })),
            {
              id: 'decline',
              label: 'Move normally',
              description: 'Keep the unused Rotate card and execute Move 1.'
            }
          ]
        };
      }
      if (decision.choiceId.startsWith('pair:')) {
        const pairedCard = crabRotations.find(
          ({ id }) => `pair:${id}` === decision.choiceId
        )!;
        direction = rotate(robot.facing, pairedCard.action === 'rotate-left' ? -1 : 1);
        signedDistance = 1;
        addTrace(
          trace,
          register,
          robot.uid,
          card,
          'option-effect',
          `${robot.name} paired ${pairedCard.action} with Crab Legs and sidestepped ${direction}.`
        );
      }
    }
  }
  const crabUsed = optionDecisions[
    `r${register}-program-${robot.uid}-crab-legs`
  ]?.choiceId.startsWith('pair:') ?? false;
  const programmedPair =
    programming?.reducerVersion === RACE_REDUCER_VERSION &&
    robot.options.some(({ cardId }) => cardId === 'dual-processor')
      ? programmingPlayer?.registers[register - 1]?.pairedCardId
      : null;
  if (!crabUsed && signedDistance !== 0 && programmedPair) {
    const pairedCard = PROGRAM_CARDS.find(({ id }) => id === programmedPair);
    const effect = pairedCard
      ? applyOptionEffect('dual-processor', {
          action: card.action,
          pairedAction: pairedCard.action
        })
      : null;
    if (pairedCard && effect?.active && effect.movementDistance !== undefined) {
      signedDistance = effect.movementDistance;
      rotationAfterMovement = effect.rotationAfterMovement;
      addTrace(
        trace,
        register,
        robot.uid,
        card,
        'option-effect',
        `${robot.name} programmed ${pairedCard.action} with Dual Processor.`
      );
    }
  }
  if (
    !crabUsed &&
    programming?.reducerVersion !== RACE_REDUCER_VERSION &&
    signedDistance !== 0 &&
    robot.options.some(({ cardId }) => cardId === 'dual-processor') &&
    availableRotations.length > 0
  ) {
    const decisionId = `r${register}-program-${robot.uid}-dual-processor`;
    const decision = optionDecisions[decisionId];
    const validChoiceIds = new Set([
      'decline',
      ...availableRotations.map(({ id }) => `pair:${id}`)
    ]);
    if (
      !decision ||
      decision.uid !== robot.uid ||
      !validChoiceIds.has(decision.choiceId)
    ) {
      addTrace(
        trace,
        register,
        robot.uid,
        card,
        'option-decision-required',
        `${robot.name} must decide whether to pair movement with Dual Processor.`
      );
      return {
        decisionId,
        uid: robot.uid,
        cardId: 'dual-processor',
        timing: 'program-movement',
        register: register as RegisterNumber,
        heading: 'Use Dual Processor?',
        prompt: 'Pair an unused Rotate card, shorten movement, then rotate?',
        tabletopPrompt: 'Use Dual Processor for this movement',
        choices: [
          ...availableRotations.map((pairedCard) => ({
            id: `pair:${pairedCard.id}`,
            label: `Pair ${pairedCard.action}`,
            description: `Pair the unused ${pairedCard.action} ${pairedCard.priority} card.`,
            cardId: 'dual-processor' as const
          })),
          {
            id: 'decline',
            label: 'Move normally',
            description: 'Keep the unused Rotate card and execute movement normally.'
          }
        ]
      };
    }
    if (decision.choiceId.startsWith('pair:')) {
      const pairedCard = availableRotations.find(
        ({ id }) => `pair:${id}` === decision.choiceId
      )!;
      const effect = applyOptionEffect('dual-processor', {
        action: card.action,
        pairedAction: pairedCard.action
      });
      if (effect.active && effect.movementDistance !== undefined) {
        signedDistance = effect.movementDistance;
        rotationAfterMovement = effect.rotationAfterMovement;
        addTrace(
          trace,
          register,
          robot.uid,
          card,
          'option-effect',
          `${robot.name} paired ${pairedCard.action} with Dual Processor.`
        );
      }
    }
  }
  for (let step = 1; step <= Math.abs(signedDistance); step += 1) {
    const result = translateOneCell(
      robots,
      robot,
      direction,
      step,
      register,
      card,
      trace,
      'program',
      course,
      programming,
      optionDeck,
      optionDecisions
    );
    if (result.pendingOptionDecision) return result.pendingOptionDecision;
    if (result.actorDestroyed) return null;
    if (!result.moved) break;
  }
  if (rotationAfterMovement) {
    const before = robot.facing;
    robot.facing = rotate(robot.facing, rotationAfterMovement);
    addTrace(
      trace,
      register,
      robot.uid,
      card,
      'option-effect',
      `${robot.name}'s dual processor rotated from ${before} to ${robot.facing}.`
    );
  }
  return null;
}

interface ConveyorIntent {
  robot: RaceRobotPosition;
  conveyor: Extract<BoardElement, { kind: 'conveyor' }>;
  nextX: number;
  nextY: number;
}

function elementAt(
  cells: readonly BoardCell[],
  x: number,
  y: number,
  kind: BoardElement['kind']
) {
  return cells
    .find((cell) => cell.x === x && cell.y === y)
    ?.elements.find((element) => element.kind === kind);
}

function mechanicalArmReaches(
  robot: RaceRobotPosition,
  x: number,
  y: number,
  course: CompiledCourse
) {
  const dx = x - robot.x;
  const dy = y - robot.y;
  if (Math.max(Math.abs(dx), Math.abs(dy)) !== 1) return false;
  if (dx === 0) {
    return !movementBlockedByWall(robot.x, robot.y, dy < 0 ? 'north' : 'south', course);
  }
  if (dy === 0) {
    return !movementBlockedByWall(robot.x, robot.y, dx < 0 ? 'west' : 'east', course);
  }
  const horizontal = dx < 0 ? 'west' : 'east';
  const vertical = dy < 0 ? 'north' : 'south';
  return (
    (!movementBlockedByWall(robot.x, robot.y, horizontal, course) &&
      !movementBlockedByWall(robot.x + dx, robot.y, vertical, course)) ||
    (!movementBlockedByWall(robot.x, robot.y, vertical, course) &&
      !movementBlockedByWall(robot.x, robot.y + dy, horizontal, course))
  );
}

function hasMechanicalArm(robot: RaceRobotPosition) {
  return robot.options.some(({ cardId }) => cardId === 'mechanical-arm');
}

function resolveConveyorSubstep(
  robots: RaceRobotPosition[],
  register: number,
  trace: ResolutionTraceEntry[],
  expressOnly: boolean,
  cells: readonly BoardCell[],
  optionPlans: Readonly<Record<string, OptionTurnPlan>>,
  course: CompiledCourse
) {
  const intents: ConveyorIntent[] = [];
  for (const robot of robots.filter(({ status }) => status === 'active')) {
    const conveyor = elementAt(cells, robot.x, robot.y, 'conveyor') as
      | Extract<BoardElement, { kind: 'conveyor' }>
      | undefined;
    if (!conveyor || (expressOnly && !conveyor.express)) continue;
    const [dx, dy] = steps[conveyor.direction];
    if (movementBlockedByWall(robot.x, robot.y, conveyor.direction, course)) {
      addTrace(
        trace,
        register,
        robot.uid,
        null,
        'conveyor-conflict',
        `${robot.name}'s ${expressOnly ? 'express ' : ''}conveyor move was blocked by a wall.`
      );
      continue;
    }
    intents.push({
      robot,
      conveyor,
      nextX: robot.x + dx,
      nextY: robot.y + dy
    });
  }

  const rejected = new Set<string>();
  const destinations = new Map<string, ConveyorIntent[]>();
  for (const intent of intents) {
    const key = `${intent.nextX},${intent.nextY}`;
    destinations.set(key, [...(destinations.get(key) ?? []), intent]);
  }
  for (const destinationIntents of destinations.values()) {
    if (destinationIntents.length > 1) {
      for (const { robot } of destinationIntents) rejected.add(robot.uid);
    }
  }

  for (const origin of intents) {
    const path: string[] = [];
    let current: ConveyorIntent | undefined = origin;
    while (current && !rejected.has(current.robot.uid)) {
      const repeatedAt = path.indexOf(current.robot.uid);
      if (repeatedAt >= 0) {
        for (const uid of path.slice(repeatedAt)) rejected.add(uid);
        break;
      }
      path.push(current.robot.uid);
      const occupant = activeRobotAt(
        robots,
        current.nextX,
        current.nextY,
        current.robot.uid
      );
      current = occupant
        ? intents.find(({ robot }) => robot.uid === occupant.uid)
        : undefined;
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const intent of intents) {
      if (rejected.has(intent.robot.uid)) continue;
      const occupant = activeRobotAt(robots, intent.nextX, intent.nextY, intent.robot.uid);
      if (!occupant) continue;
      const occupantIntent = intents.find(({ robot }) => robot.uid === occupant.uid);
      if (!occupantIntent || rejected.has(occupant.uid)) {
        rejected.add(intent.robot.uid);
        changed = true;
      }
    }
  }

  for (const intent of intents.filter(({ robot }) => rejected.has(robot.uid))) {
    addTrace(
      trace,
      register,
      intent.robot.uid,
      null,
      'conveyor-conflict',
      `${intent.robot.name}'s ${expressOnly ? 'express ' : ''}conveyor intent to ` +
        `(${intent.nextX},${intent.nextY}) conflicted; the robot stayed still.`
    );
  }

  for (const { robot, conveyor, nextX, nextY } of intents.filter(
    ({ robot }) => !rejected.has(robot.uid)
  )) {
    if (!courseContains(nextX, nextY, course)) {
      destroyRobot(robots, robot, 'edge', register, null, trace);
      continue;
    }
    if (courseHasPit(nextX, nextY, course)) {
      destroyRobot(robots, robot, 'pit', register, null, trace);
      continue;
    }
    robot.x = nextX;
    robot.y = nextY;
    const gyroscopeActive =
      robot.options.some(({ cardId }) => cardId === 'gyroscopic-stabilizer') &&
      optionPlanFor(optionPlans, robot.uid).activations.some(
        ({ cardId }) => cardId === 'gyroscopic-stabilizer'
      );
    if (!gyroscopeActive && conveyor.turn === 'left') {
      robot.facing = rotate(robot.facing, -1);
    }
    if (!gyroscopeActive && conveyor.turn === 'right') {
      robot.facing = rotate(robot.facing, 1);
    }
    addTrace(
      trace,
      register,
      robot.uid,
      null,
      expressOnly ? 'express-conveyor' : 'conveyor',
      `${robot.name} rode the ${expressOnly ? 'express ' : ''}conveyor to ` +
        `(${robot.x},${robot.y})${conveyor.turn ? ` and turned ${conveyor.turn}` : ''}.`
    );
  }
}

function resolveExpressConveyors(
  robots: RaceRobotPosition[],
  register: number,
  trace: ResolutionTraceEntry[],
  cells: readonly BoardCell[] = defaultCourseCells,
  optionPlans: Readonly<Record<string, OptionTurnPlan>> = {},
  course: CompiledCourse = defaultCourse
) {
  resolveConveyorSubstep(robots, register, trace, true, cells, optionPlans, course);
}

function resolveNormalConveyors(
  robots: RaceRobotPosition[],
  register: number,
  trace: ResolutionTraceEntry[],
  cells: readonly BoardCell[] = defaultCourseCells,
  optionPlans: Readonly<Record<string, OptionTurnPlan>> = {},
  course: CompiledCourse = defaultCourse
) {
  resolveConveyorSubstep(robots, register, trace, false, cells, optionPlans, course);
}

function resolvePushers(
  robots: RaceRobotPosition[],
  register: number,
  trace: ResolutionTraceEntry[],
  cells: readonly BoardCell[] = defaultCourseCells,
  optionPlans: Readonly<Record<string, OptionTurnPlan>> = {},
  course: CompiledCourse = defaultCourse
) {
  for (const robot of [...robots]) {
    if (robot.status !== 'active') continue;
    const pusher = elementAt(cells, robot.x, robot.y, 'pusher') as
      | Extract<BoardElement, { kind: 'pusher' }>
      | undefined;
    if (!pusher?.activeRegisters.includes(register)) continue;
    translateOneCell(
      robots,
      robot,
      pusher.direction,
      1,
      register,
      null,
      trace,
      'pusher',
      course
    );
  }
}

function resolveGears(
  robots: RaceRobotPosition[],
  register: number,
  trace: ResolutionTraceEntry[],
  cells: readonly BoardCell[] = defaultCourseCells,
  optionPlans: Readonly<Record<string, OptionTurnPlan>> = {}
) {
  for (const robot of robots) {
    if (robot.status !== 'active') continue;
    const gear = elementAt(cells, robot.x, robot.y, 'gear') as
      | Extract<BoardElement, { kind: 'gear' }>
      | undefined;
    if (!gear) continue;
    if (
      robot.options.some(({ cardId }) => cardId === 'gyroscopic-stabilizer') &&
      optionPlanFor(optionPlans, robot.uid).activations.some(
        ({ cardId }) => cardId === 'gyroscopic-stabilizer'
      )
    ) {
      addTrace(
        trace,
        register,
        robot.uid,
        null,
        'option-effect',
        `${robot.name}'s gyroscopic stabilizer ignored the gear rotation.`
      );
      continue;
    }
    const before = robot.facing;
    robot.facing = rotate(robot.facing, gear.rotation === 'clockwise' ? 1 : -1);
    addTrace(
      trace,
      register,
      robot.uid,
      null,
      'gear',
      `${robot.name} rotated ${gear.rotation} from ${before} to ${robot.facing}.`
    );
  }
}

export function resolveBoardElements(
  robots: RaceRobotPosition[],
  register: number,
  trace: ResolutionTraceEntry[],
  cells: readonly BoardCell[] = defaultCourseCells,
  optionPlans: Readonly<Record<string, OptionTurnPlan>> = {},
  course: CompiledCourse = defaultCourse
) {
  resolveExpressConveyors(robots, register, trace, cells, optionPlans, course);
  resolveNormalConveyors(robots, register, trace, cells, optionPlans, course);
  resolvePushers(robots, register, trace, cells, optionPlans, course);
  resolveGears(robots, register, trace, cells, optionPlans);
}

export function lockedRegisterNumbersForDamage(damage: number): RegisterNumber[] {
  if (!Number.isInteger(damage) || damage < 0 || damage > 9) {
    throw new Error('Lockable damage must be an integer from zero through nine.');
  }
  const lockedCount = Math.max(0, damage - 4);
  return Array.from(
    { length: lockedCount },
    (_, index) => (5 - index) as RegisterNumber
  ).sort((left, right) => left - right);
}

function synchronizeLockedRegisters(
  robot: RaceRobotPosition,
  programming: ProgrammingState
) {
  const player = programming.players.find(({ uid }) => uid === robot.uid);
  if (robot.status !== 'active') return;
  // Taking damage can add locks, but must not remove locks imposed by Fire Control.
  // Repairs, power-down, and destruction handle unlocking separately.
  const expected = [...new Set([
    ...robot.lockedRegisters.map(({ register }) => register),
    ...lockedRegisterNumbersForDamage(robot.damage)
  ])].sort((left, right) => left - right);
  robot.lockedRegisters = expected.flatMap((register) => {
    const retained = robot.lockedRegisters.find((locked) => locked.register === register);
    const programmedRegister = player?.registers[register - 1];
    const cardId =
      retained?.cardId ??
      programmedRegister?.cardId ??
      (robot.poweredDown ? programming.drawPile.shift() : undefined);
    const pairedCardId = retained?.pairedCardId ?? programmedRegister?.pairedCardId ?? null;
    return cardId
      ? [{ register, cardId, ...(pairedCardId ? { pairedCardId } : {}) }]
      : [];
  });
}

interface LaserHit {
  sourceUid: string | null;
  targetUid: string;
  kind: 'board-laser' | 'robot-laser';
  damage: 1 | 2 | 3 | 4;
  direction: Direction;
  pushDirection?: Direction;
  beam?: RobotLaserBeam;
}

interface LaserDamageStep {
  robots: RaceRobotPosition[];
  trace: ResolutionTraceEntry[];
}

interface LaserSnapshotResult {
  laserTrace: ResolutionTraceEntry[];
  laserBeams: RobotLaserBeam[];
  damageSteps: LaserDamageStep[];
  pendingOptionDecision: PendingOptionDecision | null;
  programOverrides?: {
    targetUid: string;
    register: RegisterNumber;
    cardId: ProgramCard['id'];
    controllerUid?: string;
  }[];
  programCardsConsumed?: number;
}

function cloneRaceRobots(source: readonly RaceRobotPosition[]): RaceRobotPosition[] {
  return source.map((robot) => ({
    ...robot,
    archive: { ...robot.archive },
    options: robot.options.map((option) => ({ ...option })),
    lockedRegisters: robot.lockedRegisters.map((locked) => ({ ...locked })),
    touchedFlags: [...robot.touchedFlags]
  }));
}

function dealOneDamage(
  robots: RaceRobotPosition[],
  target: RaceRobotPosition,
  register: number,
  trace: ResolutionTraceEntry[],
  programming: ProgrammingState,
  optionDeck?: OptionDeckState,
  cardId: OptionCardId | null = null
) {
  if (cardId && optionDeck && discardOwnedOption(target.options, optionDeck, cardId)) {
    addTrace(
      trace,
      register,
      target.uid,
      null,
      'option-damage-prevented',
      `${target.name} discarded ${cardId.replaceAll('-', ' ')} to prevent one damage.`
    );
    return;
  }
  const ablative = target.options.find(({ cardId }) => cardId === 'ablative-coat');
  if (ablative) {
    const effect = applyOptionEffect('ablative-coat', {
      payloadSpent: ablative.spent
    });
    ablative.spent = effect.payloadSpent ?? ablative.spent;
    addTrace(
      trace,
      register,
      target.uid,
      null,
      'option-damage-prevented',
      `${target.name}'s ablative coat absorbed one damage (${ablative.spent}/3).`
    );
    if (effect.discard) {
      if (optionDeck) {
        discardOwnedOption(target.options, optionDeck, 'ablative-coat');
      } else {
        target.options.splice(target.options.indexOf(ablative), 1);
      }
    }
    return;
  }
  target.damage += 1;
  addTrace(
    trace,
    register,
    target.uid,
    null,
    'damage',
    `${target.name} took one damage and now has ${target.damage}.`
  );
  if (target.damage >= 10) {
    destroyRobot(robots, target, 'damage', register, null, trace);
  } else {
    synchronizeLockedRegisters(target, programming);
  }
}

function resolveOptionDamage(
  robots: RaceRobotPosition[],
  target: RaceRobotPosition,
  register: number,
  trace: ResolutionTraceEntry[],
  programming: ProgrammingState,
  optionDeck: OptionDeckState | undefined,
  optionDecisions: Readonly<Record<string, OptionDecision>>,
  decisionId: string,
  sourceLabel: string
): PendingOptionDecision | null {
  if (target.options.some(({ cardId }) => cardId === 'ablative-coat')) {
    dealOneDamage(robots, target, register, trace, programming, optionDeck);
    return null;
  }
  const choice = optionDecisions[decisionId];
  const eligibleCardIds = target.options.map(({ cardId }) => cardId);
  const validChoice =
    choice?.uid === target.uid &&
    (choice.choiceId === 'take-damage' ||
      (choice.choiceId.startsWith('discard:') &&
        eligibleCardIds.includes(choice.choiceId.slice('discard:'.length) as OptionCardId)));
  if (eligibleCardIds.length > 0 && !validChoice) {
    addTrace(
      trace,
      register,
      target.uid,
      null,
      'damage-choice-required',
      `${target.name} must choose whether to take damage or discard an Option from ${sourceLabel}.`
    );
    return {
      decisionId,
      uid: target.uid,
      cardId: null,
      timing: 'damage',
      register: register as RegisterNumber,
      heading: `${sourceLabel} incoming`,
      prompt: 'Choose now: discard one Option, or take the damage.',
      tabletopPrompt: `Check your controller: ${sourceLabel.toLowerCase()}`,
      choices: [
        ...eligibleCardIds.map((cardId) => ({
          id: `discard:${cardId}`,
          label: `Discard ${OPTION_CARDS_BY_ID.get(cardId)?.name ?? cardId.replaceAll('-', ' ')} to prevent this damage`,
          description: 'Destroy this Option to prevent one damage.',
          cardId
        })),
        {
          id: 'take-damage',
          label: 'Take this damage',
          description: 'Keep every Option and receive one damage.'
        }
      ]
    };
  }
  const selectedCardId =
    validChoice &&
    choice.choiceId.startsWith('discard:') &&
    eligibleCardIds.includes(choice.choiceId.slice('discard:'.length) as OptionCardId)
      ? (choice.choiceId.slice('discard:'.length) as OptionCardId)
      : null;
  if (choice?.choiceId === 'take-damage') {
    addTrace(
      trace,
      register,
      target.uid,
      null,
      'damage-choice-resolved',
      `${target.name} chose not to discard an Option from ${sourceLabel}.`
    );
  }
  dealOneDamage(robots, target, register, trace, programming, optionDeck, selectedCardId);
  return null;
}

export function resolveLaserSnapshot(
  robots: RaceRobotPosition[],
  register: number,
  trace: ResolutionTraceEntry[],
  programming: ProgrammingState,
  cells: readonly BoardCell[] = defaultCourseCells,
  optionDeck?: OptionDeckState,
  optionDecisions: Readonly<Record<string, OptionDecision>> = {},
  optionPlans: Readonly<Record<string, OptionTurnPlan>> = {},
  course: CompiledCourse = defaultCourse,
  availableProgramDrawPile: readonly ProgramCard['id'][] = programming.drawPile
): LaserSnapshotResult {
  const activeSnapshot = cloneRaceRobots(
    robots.filter(({ status }) => status === 'active')
  );
  const hits: LaserHit[] = [];
  const weaponBeams: RobotLaserBeam[] = [];
  const weaponProgramOverrides: NonNullable<LaserSnapshotResult['programOverrides']> = [];
  let programCardsConsumed = 0;
  const traceStart = trace.length;
  const firstRobotInLaserPath = (
    shooter: RaceRobotPosition,
    direction: Direction
  ) => {
    const [dx, dy] = steps[direction];
    let cursorX = shooter.x;
    let cursorY = shooter.y;
    while (courseContains(cursorX, cursorY, course)) {
      if (movementBlockedByWall(cursorX, cursorY, direction, course)) return null;
      cursorX += dx;
      cursorY += dy;
      if (!courseContains(cursorX, cursorY, course)) return null;
      const target = activeRobotAt(activeSnapshot, cursorX, cursorY, shooter.uid);
      if (target) return target;
    }
    return null;
  };

  for (const shooter of activeSnapshot.filter(
    ({ poweredDown, options }) =>
      !poweredDown && options.some(({ cardId }) => cardId === 'scrambler')
  )) {
    const target = firstRobotInLaserPath(shooter, shooter.facing);
    if (!target || register >= 5 || !availableProgramDrawPile[0]) continue;
    const decisionId = `r${register}-laser-${shooter.uid}-scrambler`;
    const decision = optionDecisions[decisionId];
    if (
      !decision ||
      decision.uid !== shooter.uid ||
      !['use', 'decline'].includes(decision.choiceId)
    ) {
      addTrace(
        trace,
        register,
        shooter.uid,
        null,
        'option-decision-required',
        `${shooter.name} must decide whether Scrambler replaces ${target.name}'s next Program.`
      );
      return {
        laserTrace: trace.slice(traceStart),
        laserBeams: [],
        damageSteps: [],
        pendingOptionDecision: {
          decisionId,
          uid: shooter.uid,
          cardId: 'scrambler',
          timing: 'robot-lasers',
          register: register as RegisterNumber,
          heading: 'Use Scrambler?',
          prompt: `Replace ${target.name}'s register ${register + 1} with the top Program card?`,
          tabletopPrompt: 'Use Scrambler on the next register',
          choices: [
            {
              id: 'use',
              label: 'Scramble next register',
              description: 'Replace the target’s next Program with the top deck card.',
              cardId: 'scrambler'
            },
            {
              id: 'decline',
              label: 'Fire normally',
              description: 'Fire the main laser normally.'
            }
          ]
        }
      };
    }
    addTrace(
      trace,
      register,
      shooter.uid,
      null,
      'option-decision-resolved',
      decision.choiceId === 'use'
        ? `${shooter.name} armed scrambler against ${target.name}.`
        : `${shooter.name} left scrambler inactive.`
    );
  }

  for (const shooter of activeSnapshot.filter(
    ({ poweredDown, options }) =>
      !poweredDown && options.some(({ cardId }) => cardId === 'radio-control')
  )) {
    if (
      optionDecisions[`r${register}-laser-${shooter.uid}-scrambler`]
        ?.choiceId === 'use'
    ) {
      continue;
    }
    const target = firstRobotInLaserPath(shooter, shooter.facing);
    if (!target || register >= 5) continue;
    const decisionId = `r${register}-laser-${shooter.uid}-radio-control`;
    const decision = optionDecisions[decisionId];
    if (
      !decision ||
      decision.uid !== shooter.uid ||
      !['use', 'decline'].includes(decision.choiceId)
    ) {
      addTrace(
        trace,
        register,
        shooter.uid,
        null,
        'option-decision-required',
        `${shooter.name} must decide whether Radio Control copies its remaining Program to ${target.name}.`
      );
      return {
        laserTrace: trace.slice(traceStart),
        laserBeams: [],
        damageSteps: [],
        pendingOptionDecision: {
          decisionId,
          uid: shooter.uid,
          cardId: 'radio-control',
          timing: 'robot-lasers',
          register: register as RegisterNumber,
          heading: 'Use Radio Control?',
          prompt: `Replace ${target.name}'s remaining registers with your Program?`,
          tabletopPrompt: 'Use Radio Control for the remaining Program',
          choices: [
            {
              id: 'use',
              label: 'Transmit remaining Program',
              description: 'Replace the target’s later registers with your later registers.',
              cardId: 'radio-control'
            },
            {
              id: 'decline',
              label: 'Fire normally',
              description: 'Fire the main laser normally.'
            }
          ]
        }
      };
    }
    addTrace(
      trace,
      register,
      shooter.uid,
      null,
      'option-decision-resolved',
      decision.choiceId === 'use'
        ? `${shooter.name} armed radio control against ${target.name}.`
        : `${shooter.name} left radio control inactive.`
    );
  }

  for (const shooter of activeSnapshot.filter(
    ({ poweredDown, options }) =>
      !poweredDown && options.some(({ cardId }) => cardId === 'fire-control')
  )) {
    if (
      optionDecisions[`r${register}-laser-${shooter.uid}-scrambler`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-radio-control`]
        ?.choiceId === 'use'
    ) {
      continue;
    }
    const target = firstRobotInLaserPath(shooter, shooter.facing);
    if (!target) continue;
    const targetProgram = programming.players.find(({ uid }) => uid === target.uid);
    const lockChoices = targetProgram?.registers.flatMap((candidate, index) =>
      candidate.cardId &&
      !target.lockedRegisters.some(({ register }) => register === index + 1)
        ? [
            {
              id: `lock:${index + 1}`,
              label: `Lock register ${index + 1}`,
              description: `Lock ${target.name}'s register ${index + 1} instead of damage.`,
              cardId: 'fire-control' as const
            }
          ]
        : []
    ) ?? [];
    const destroyChoices = target.options.map(({ cardId }) => ({
      id: `destroy:${cardId}`,
      label: `Destroy ${OPTION_CARDS_BY_ID.get(cardId)?.name ?? cardId}`,
      description: `Destroy ${target.name}'s named Option instead of damage.`,
      cardId: 'fire-control' as const
    }));
    if (lockChoices.length === 0 && destroyChoices.length === 0) continue;
    const decisionId = `r${register}-laser-${shooter.uid}-fire-control`;
    const decision = optionDecisions[decisionId];
    const choiceIds = new Set([
      'decline',
      ...lockChoices.map(({ id }) => id),
      ...destroyChoices.map(({ id }) => id)
    ]);
    if (
      !decision ||
      decision.uid !== shooter.uid ||
      !choiceIds.has(decision.choiceId)
    ) {
      addTrace(
        trace,
        register,
        shooter.uid,
        null,
        'option-decision-required',
        `${shooter.name} must decide how Fire Control affects ${target.name}.`
      );
      return {
        laserTrace: trace.slice(traceStart),
        laserBeams: [],
        damageSteps: [],
        pendingOptionDecision: {
          decisionId,
          uid: shooter.uid,
          cardId: 'fire-control',
          timing: 'robot-lasers',
          register: register as RegisterNumber,
          heading: 'Use Fire Control?',
          prompt: `Replace the main-laser damage to ${target.name}?`,
          tabletopPrompt: 'Choose Fire Control effect for this hit',
          choices: [
            ...lockChoices,
            ...destroyChoices,
            {
              id: 'decline',
              label: 'Deal normal damage',
              description: 'Do not use Fire Control for this hit.'
            }
          ]
        }
      };
    }
    addTrace(
      trace,
      register,
      shooter.uid,
      null,
      'option-decision-resolved',
      decision.choiceId === 'decline'
        ? `${shooter.name} left fire control inactive.`
        : `${shooter.name} armed fire control against ${target.name}.`
    );
  }

  for (const shooter of activeSnapshot.filter(
    ({ poweredDown, options }) =>
      !poweredDown && options.some(({ cardId }) => cardId === 'mini-howitzer')
  )) {
    if (
      optionDecisions[`r${register}-laser-${shooter.uid}-scrambler`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-radio-control`]
        ?.choiceId === 'use' ||
      (optionDecisions[`r${register}-laser-${shooter.uid}-fire-control`]
        ?.choiceId !== undefined &&
      optionDecisions[`r${register}-laser-${shooter.uid}-fire-control`]
        ?.choiceId !== 'decline')
    ) {
      continue;
    }
    const target = firstRobotInLaserPath(shooter, shooter.facing);
    if (!target) continue;
    const decisionId = `r${register}-laser-${shooter.uid}-mini-howitzer`;
    const decision = optionDecisions[decisionId];
    if (
      !decision ||
      decision.uid !== shooter.uid ||
      !['use', 'decline'].includes(decision.choiceId)
    ) {
      addTrace(
        trace,
        register,
        shooter.uid,
        null,
        'option-decision-required',
        `${shooter.name} must decide whether to replace its main laser with Mini Howitzer.`
      );
      return {
        laserTrace: trace.slice(traceStart),
        laserBeams: [],
        damageSteps: [],
        pendingOptionDecision: {
          decisionId,
          uid: shooter.uid,
          cardId: 'mini-howitzer',
          timing: 'robot-lasers',
          register: register as RegisterNumber,
          heading: 'Use Mini Howitzer?',
          prompt: `Deal one damage to ${target.name} and push it one space away?`,
          tabletopPrompt: 'Use Mini Howitzer for this register',
          choices: [
            {
              id: 'use',
              label: 'Fire Mini Howitzer',
              description: 'Spend one shot to deal one damage and push one space away.',
              cardId: 'mini-howitzer'
            },
            {
              id: 'decline',
              label: 'Fire normally',
              description: 'Fire the main laser normally.'
            }
          ]
        }
      };
    }
    addTrace(
      trace,
      register,
      shooter.uid,
      null,
      'option-decision-resolved',
      decision.choiceId === 'use'
        ? `${shooter.name} armed mini howitzer against ${target.name}.`
        : `${shooter.name} left mini howitzer inactive.`
    );
  }

  for (const shooter of activeSnapshot.filter(
    ({ poweredDown, options }) =>
      !poweredDown && options.some(({ cardId }) => cardId === 'tractor-beam')
  )) {
    if (
      optionDecisions[`r${register}-laser-${shooter.uid}-mini-howitzer`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-scrambler`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-radio-control`]
        ?.choiceId === 'use' ||
      (optionDecisions[`r${register}-laser-${shooter.uid}-fire-control`]
        ?.choiceId !== undefined &&
        optionDecisions[`r${register}-laser-${shooter.uid}-fire-control`]
          ?.choiceId !== 'decline')
    ) {
      continue;
    }
    const target = firstRobotInLaserPath(shooter, shooter.facing);
    const range = target
      ? Math.abs(target.x - shooter.x) + Math.abs(target.y - shooter.y)
      : 0;
    if (!target || range <= 1) continue;
    const decisionId = `r${register}-laser-${shooter.uid}-tractor-beam`;
    const decision = optionDecisions[decisionId];
    if (
      !decision ||
      decision.uid !== shooter.uid ||
      !['use', 'decline'].includes(decision.choiceId)
    ) {
      addTrace(
        trace,
        register,
        shooter.uid,
        null,
        'option-decision-required',
        `${shooter.name} must decide whether to replace its main laser with Tractor Beam.`
      );
      return {
        laserTrace: trace.slice(traceStart),
        laserBeams: [],
        damageSteps: [],
        pendingOptionDecision: {
          decisionId,
          uid: shooter.uid,
          cardId: 'tractor-beam',
          timing: 'robot-lasers',
          register: register as RegisterNumber,
          heading: 'Use Tractor Beam?',
          prompt: `Pull ${target.name} one space closer instead of firing the main laser?`,
          tabletopPrompt: 'Use Tractor Beam for this register',
          choices: [
            {
              id: 'use',
              label: 'Pull with Tractor Beam',
              description: 'Replace the main laser with a one-space pull closer.',
              cardId: 'tractor-beam'
            },
            {
              id: 'decline',
              label: 'Fire normally',
              description: 'Fire the main laser normally.'
            }
          ]
        }
      };
    }
    addTrace(
      trace,
      register,
      shooter.uid,
      null,
      'option-decision-resolved',
      decision.choiceId === 'use'
        ? `${shooter.name} armed tractor beam against ${target.name}.`
        : `${shooter.name} left tractor beam inactive.`
    );
  }

  for (const shooter of activeSnapshot.filter(
    ({ poweredDown, options }) =>
      !poweredDown && options.some(({ cardId }) => cardId === 'pressor-beam')
  )) {
    if (
      optionDecisions[`r${register}-laser-${shooter.uid}-tractor-beam`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-mini-howitzer`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-scrambler`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-radio-control`]
        ?.choiceId === 'use' ||
      (optionDecisions[`r${register}-laser-${shooter.uid}-fire-control`]
        ?.choiceId !== undefined &&
        optionDecisions[`r${register}-laser-${shooter.uid}-fire-control`]
          ?.choiceId !== 'decline')
    ) {
      continue;
    }
    const target = firstRobotInLaserPath(shooter, shooter.facing);
    if (!target) continue;
    const decisionId = `r${register}-laser-${shooter.uid}-pressor-beam`;
    const decision = optionDecisions[decisionId];
    if (
      !decision ||
      decision.uid !== shooter.uid ||
      !['use', 'decline'].includes(decision.choiceId)
    ) {
      addTrace(
        trace,
        register,
        shooter.uid,
        null,
        'option-decision-required',
        `${shooter.name} must decide whether to replace its main laser with Pressor Beam.`
      );
      return {
        laserTrace: trace.slice(traceStart),
        laserBeams: [],
        damageSteps: [],
        pendingOptionDecision: {
          decisionId,
          uid: shooter.uid,
          cardId: 'pressor-beam',
          timing: 'robot-lasers',
          register: register as RegisterNumber,
          heading: 'Use Pressor Beam?',
          prompt: `Push ${target.name} one space away instead of firing the main laser?`,
          tabletopPrompt: 'Use Pressor Beam for this register',
          choices: [
            {
              id: 'use',
              label: 'Push with Pressor Beam',
              description: 'Replace the main laser with a one-space push away.',
              cardId: 'pressor-beam'
            },
            {
              id: 'decline',
              label: 'Fire normally',
              description: 'Fire the main laser normally.'
            }
          ]
        }
      };
    }
    addTrace(
      trace,
      register,
      shooter.uid,
      null,
      'option-decision-resolved',
      decision.choiceId === 'use'
        ? `${shooter.name} armed pressor beam against ${target.name}.`
        : `${shooter.name} left pressor beam inactive.`
    );
  }

  for (const shooter of activeSnapshot.filter(
    ({ poweredDown, options }) =>
      !poweredDown && options.some(({ cardId }) => cardId === 'high-power-laser')
  )) {
    if (
      optionDecisions[`r${register}-laser-${shooter.uid}-pressor-beam`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-tractor-beam`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-mini-howitzer`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-scrambler`]
        ?.choiceId === 'use' ||
      optionDecisions[`r${register}-laser-${shooter.uid}-radio-control`]
        ?.choiceId === 'use' ||
      (optionDecisions[`r${register}-laser-${shooter.uid}-fire-control`]
        ?.choiceId !== undefined &&
        optionDecisions[`r${register}-laser-${shooter.uid}-fire-control`]
          ?.choiceId !== 'decline')
    ) {
      continue;
    }
    const [dx, dy] = steps[shooter.facing];
    let cursorX = shooter.x;
    let cursorY = shooter.y;
    let obstructionPassed = false;
    let targetBeyondObstruction = false;
    while (courseContains(cursorX, cursorY, course)) {
      if (movementBlockedByWall(cursorX, cursorY, shooter.facing, course)) {
        if (obstructionPassed) break;
        obstructionPassed = true;
      }
      cursorX += dx;
      cursorY += dy;
      if (!courseContains(cursorX, cursorY, course)) break;
      if (activeRobotAt(activeSnapshot, cursorX, cursorY, shooter.uid)) {
        if (obstructionPassed) {
          targetBeyondObstruction = true;
          break;
        }
        obstructionPassed = true;
      }
    }
    if (!targetBeyondObstruction) continue;
    const decisionId = `r${register}-laser-${shooter.uid}-high-power-laser`;
    const decision = optionDecisions[decisionId];
    if (
      !decision ||
      decision.uid !== shooter.uid ||
      !['use', 'decline'].includes(decision.choiceId)
    ) {
      addTrace(
        trace,
        register,
        shooter.uid,
        null,
        'option-decision-required',
        `${shooter.name} must decide whether its main laser passes one obstruction.`
      );
      return {
        laserTrace: trace.slice(traceStart),
        laserBeams: [],
        damageSteps: [],
        pendingOptionDecision: {
          decisionId,
          uid: shooter.uid,
          cardId: 'high-power-laser',
          timing: 'robot-lasers',
          register: register as RegisterNumber,
          heading: 'Use High-Power Laser?',
          prompt: 'Let the main laser pass through the first wall or robot in its path?',
          tabletopPrompt: 'Use High-Power Laser for this register',
          choices: [
            {
              id: 'use',
              label: 'Pass the obstruction',
              description: 'The main laser passes one wall or robot; a passed robot is hit.',
              cardId: 'high-power-laser'
            },
            {
              id: 'decline',
              label: 'Fire normally',
              description: 'The main laser stops at the first wall or robot.'
            }
          ]
        }
      };
    }
    addTrace(
      trace,
      register,
      shooter.uid,
      null,
      'option-decision-resolved',
      decision.choiceId === 'use'
        ? `${shooter.name} used high-power laser to pass one obstruction.`
        : `${shooter.name} fired its main laser normally.`
    );
  }

  const laserSegments = cells.flatMap((cell) =>
    cell.elements
      .filter(
        (element): element is Extract<BoardElement, { kind: 'laser' }> =>
          element.kind === 'laser'
      )
      .map((laser) => ({ cell, laser }))
  );
  const segmentAt = (
    x: number,
    y: number,
    direction: Direction,
    beamCount: 1 | 2 | 3
  ) =>
    laserSegments.find(
      ({ cell, laser }) =>
        cell.x === x &&
        cell.y === y &&
        laser.direction === direction &&
        laser.beamCount === beamCount
    );
  const laserSources = laserSegments.filter(({ cell, laser }) => {
    const [dx, dy] = steps[laser.direction];
    return !segmentAt(cell.x - dx, cell.y - dy, laser.direction, laser.beamCount);
  });
  for (const { cell, laser } of laserSources) {
    const [dx, dy] = steps[laser.direction];
    let cursorX = cell.x;
    let cursorY = cell.y;
    while (segmentAt(cursorX, cursorY, laser.direction, laser.beamCount)) {
      const target = activeRobotAt(activeSnapshot, cursorX, cursorY);
      if (target) {
        hits.push({
          sourceUid: null,
          targetUid: target.uid,
          kind: 'board-laser',
          damage: laser.beamCount,
          direction: laser.direction
        });
        break;
      }
      if (movementBlockedByWall(cursorX, cursorY, laser.direction, course)) break;
      cursorX += dx;
      cursorY += dy;
    }
  }

  for (const shooter of activeSnapshot.filter(({ poweredDown }) => !poweredDown)) {
    const directions = [
      shooter.facing,
      ...(shooter.options.some(({ cardId }) => cardId === 'rear-laser')
        ? [opposite[shooter.facing]]
        : [])
    ];
    for (const firingDirection of directions) {
      if (
        firingDirection === shooter.facing &&
        optionDecisions[`r${register}-laser-${shooter.uid}-scrambler`]
          ?.choiceId === 'use'
      ) {
        const snapshotTarget = firstRobotInLaserPath(shooter, firingDirection);
        const target = snapshotTarget
          ? robots.find(({ uid }) => uid === snapshotTarget.uid)
          : undefined;
        const replacementCardId = availableProgramDrawPile[programCardsConsumed];
        if (snapshotTarget && target?.status === 'active' && replacementCardId) {
          weaponBeams.push({
            id: `r${register}-${shooter.uid}-${target.uid}-scrambler`,
            sourceUid: shooter.uid,
            targetUid: target.uid,
            fromX: shooter.x,
            fromY: shooter.y,
            toX: snapshotTarget.x,
            toY: snapshotTarget.y,
            beamCount: 1
          });
          weaponProgramOverrides.push({
            targetUid: target.uid,
            register: (register + 1) as RegisterNumber,
            cardId: replacementCardId
          });
          programCardsConsumed += 1;
          addTrace(
            trace,
            register,
            shooter.uid,
            null,
            'option-effect',
            `${shooter.name}'s scrambler replaced ${target.name}'s register ` +
              `${register + 1} with ${replacementCardId}.`
          );
        }
        continue;
      }
      if (
        firingDirection === shooter.facing &&
        optionDecisions[`r${register}-laser-${shooter.uid}-radio-control`]
          ?.choiceId === 'use'
      ) {
        const snapshotTarget = firstRobotInLaserPath(shooter, firingDirection);
        const target = snapshotTarget
          ? robots.find(({ uid }) => uid === snapshotTarget.uid)
          : undefined;
        if (snapshotTarget && target?.status === 'active') {
          weaponBeams.push({
            id: `r${register}-${shooter.uid}-${target.uid}-radio-control`,
            sourceUid: shooter.uid,
            targetUid: target.uid,
            fromX: shooter.x,
            fromY: shooter.y,
            toX: snapshotTarget.x,
            toY: snapshotTarget.y,
            beamCount: 1
          });
          const shooterProgram = programming.players.find(
            ({ uid }) => uid === shooter.uid
          );
          for (let later = register + 1; later <= 5; later += 1) {
            const cardId = shooterProgram?.registers[later - 1]?.cardId;
            if (cardId) {
              weaponProgramOverrides.push({
                targetUid: target.uid,
                register: later as RegisterNumber,
                cardId,
                controllerUid: shooter.uid
              });
            }
          }
          addTrace(
            trace,
            register,
            shooter.uid,
            null,
            'option-effect',
            `${shooter.name}'s radio control copied registers ${register + 1}-5 to ${target.name}.`
          );
        }
        continue;
      }
      const fireControlChoice =
        optionDecisions[`r${register}-laser-${shooter.uid}-fire-control`]
          ?.choiceId;
      if (
        firingDirection === shooter.facing &&
        fireControlChoice &&
        fireControlChoice !== 'decline'
      ) {
        const snapshotTarget = firstRobotInLaserPath(shooter, firingDirection);
        const target = snapshotTarget
          ? robots.find(({ uid }) => uid === snapshotTarget.uid)
          : undefined;
        if (snapshotTarget && target?.status === 'active') {
          weaponBeams.push({
            id: `r${register}-${shooter.uid}-${target.uid}-fire-control`,
            sourceUid: shooter.uid,
            targetUid: target.uid,
            fromX: shooter.x,
            fromY: shooter.y,
            toX: snapshotTarget.x,
            toY: snapshotTarget.y,
            beamCount: 1
          });
          if (fireControlChoice.startsWith('lock:')) {
            const lockedRegister = Number(fireControlChoice.slice('lock:'.length)) as RegisterNumber;
            const lockedProgram = programming.players
              .find(({ uid }) => uid === target.uid)
              ?.registers[lockedRegister - 1];
            const cardId = lockedProgram?.cardId;
            if (
              cardId &&
              !target.lockedRegisters.some(({ register: existing }) =>
                existing === lockedRegister
              )
            ) {
              target.lockedRegisters.push({
                register: lockedRegister,
                cardId,
                ...(lockedProgram?.pairedCardId
                  ? { pairedCardId: lockedProgram.pairedCardId }
                  : {})
              });
              target.lockedRegisters.sort((left, right) => left.register - right.register);
            }
            addTrace(
              trace,
              register,
              shooter.uid,
              null,
              'option-effect',
              `${shooter.name}'s fire control locked ${target.name}'s register ${lockedRegister}.`
            );
          } else if (fireControlChoice.startsWith('destroy:')) {
            const cardId = fireControlChoice.slice('destroy:'.length) as OptionCardId;
            if (optionDeck) {
              discardOwnedOption(target.options, optionDeck, cardId);
            } else {
              const owned = target.options.find((option) => option.cardId === cardId);
              if (owned) target.options.splice(target.options.indexOf(owned), 1);
            }
            addTrace(
              trace,
              register,
              shooter.uid,
              null,
              'option-effect',
              `${shooter.name}'s fire control destroyed ${target.name}'s ` +
                `${OPTION_CARDS_BY_ID.get(cardId)?.name ?? cardId}.`
            );
          }
        }
        continue;
      }
      if (
        firingDirection === shooter.facing &&
        optionDecisions[`r${register}-laser-${shooter.uid}-mini-howitzer`]
          ?.choiceId === 'use'
      ) {
        const snapshotTarget = firstRobotInLaserPath(shooter, firingDirection);
        const target = snapshotTarget
          ? robots.find(({ uid }) => uid === snapshotTarget.uid)
          : undefined;
        const actualShooter = robots.find(({ uid }) => uid === shooter.uid);
        const howitzer = actualShooter?.options.find(
          ({ cardId }) => cardId === 'mini-howitzer'
        );
        if (snapshotTarget && target?.status === 'active' && actualShooter && howitzer) {
          howitzer.spent += 1;
          addTrace(
            trace,
            register,
            shooter.uid,
            null,
            'option-effect',
            `${shooter.name}'s mini howitzer hit ${target.name} ` +
              `(shot ${howitzer.spent} of 5).`
          );
          hits.push({
            sourceUid: shooter.uid,
            targetUid: target.uid,
            kind: 'robot-laser',
            damage: 1,
            direction: firingDirection,
            pushDirection: firingDirection,
            beam: {
              id: `r${register}-${shooter.uid}-${target.uid}-mini-howitzer`,
              sourceUid: shooter.uid,
              targetUid: target.uid,
              fromX: shooter.x,
              fromY: shooter.y,
              toX: snapshotTarget.x,
              toY: snapshotTarget.y,
              beamCount: 1
            }
          });
          if (howitzer.spent >= 5) {
            if (optionDeck) {
              discardOwnedOption(actualShooter.options, optionDeck, 'mini-howitzer');
            } else {
              actualShooter.options.splice(actualShooter.options.indexOf(howitzer), 1);
            }
            addTrace(
              trace,
              register,
              shooter.uid,
              null,
              'option-effect',
              `${shooter.name}'s mini howitzer expended its fifth shot and was discarded.`
            );
          }
        }
        continue;
      }
      if (
        firingDirection === shooter.facing &&
        optionDecisions[`r${register}-laser-${shooter.uid}-tractor-beam`]
          ?.choiceId === 'use'
      ) {
        const snapshotTarget = firstRobotInLaserPath(shooter, firingDirection);
        const target = snapshotTarget
          ? robots.find(({ uid }) => uid === snapshotTarget.uid)
          : undefined;
        if (snapshotTarget && target?.status === 'active') {
          if (target.isSuperbot !== undefined) target.lastAggressorUid = shooter.uid;
          weaponBeams.push({
            id: `r${register}-${shooter.uid}-${target.uid}-tractor-beam`,
            sourceUid: shooter.uid,
            targetUid: target.uid,
            fromX: shooter.x,
            fromY: shooter.y,
            toX: snapshotTarget.x,
            toY: snapshotTarget.y,
            beamCount: 1
          });
          const pullDirection = opposite[firingDirection];
          addTrace(
            trace,
            register,
            shooter.uid,
            null,
            'option-effect',
            `${shooter.name}'s tractor beam pulled ${target.name} one space ${pullDirection}.`
          );
          translateOneCell(
            robots,
            target,
            pullDirection,
            1,
            register,
            null,
            trace,
            'weapon',
            course
          );
        }
        continue;
      }
      if (
        firingDirection === shooter.facing &&
        optionDecisions[`r${register}-laser-${shooter.uid}-pressor-beam`]
          ?.choiceId === 'use'
      ) {
        const snapshotTarget = firstRobotInLaserPath(shooter, firingDirection);
        const target = snapshotTarget
          ? robots.find(({ uid }) => uid === snapshotTarget.uid)
          : undefined;
        if (snapshotTarget && target?.status === 'active') {
          if (target.isSuperbot !== undefined) target.lastAggressorUid = shooter.uid;
          weaponBeams.push({
            id: `r${register}-${shooter.uid}-${target.uid}-pressor-beam`,
            sourceUid: shooter.uid,
            targetUid: target.uid,
            fromX: shooter.x,
            fromY: shooter.y,
            toX: snapshotTarget.x,
            toY: snapshotTarget.y,
            beamCount: 1
          });
          addTrace(
            trace,
            register,
            shooter.uid,
            null,
            'option-effect',
            `${shooter.name}'s pressor beam pushed ${target.name} one space ${firingDirection}.`
          );
          translateOneCell(
            robots,
            target,
            firingDirection,
            1,
            register,
            null,
            trace,
            'weapon',
            course
          );
        }
        continue;
      }
      let cursorX = shooter.x;
      let cursorY = shooter.y;
      const [dx, dy] = steps[firingDirection];
      let passBudget =
        shooter.options.some(({ cardId }) => cardId === 'high-power-laser') &&
        optionDecisions[`r${register}-laser-${shooter.uid}-high-power-laser`]
          ?.choiceId === 'use'
          ? 1
          : 0;
      const baseBeamDamage = shooter.options.some(
        ({ cardId }) => cardId === 'double-barrel-laser'
      )
        ? 2
        : 1;
      const laserMultiplier = course.course.specialRules.some(
        (rule) => rule.kind === 'robot-laser-multiplier' && rule.multiplier === 2
      ) || shooter.isSuperbot ? 2 : 1;
      const beamDamage = (baseBeamDamage * laserMultiplier) as 1 | 2 | 4;
      while (courseContains(cursorX, cursorY, course)) {
        if (movementBlockedByWall(cursorX, cursorY, firingDirection, course)) {
          if (passBudget === 0) break;
          passBudget -= 1;
        }
        cursorX += dx;
        cursorY += dy;
        if (!courseContains(cursorX, cursorY, course)) break;
        const target = activeRobotAt(activeSnapshot, cursorX, cursorY, shooter.uid);
        if (!target) continue;
        hits.push({
          sourceUid: shooter.uid,
          targetUid: target.uid,
          kind: 'robot-laser',
          damage: beamDamage,
          direction: firingDirection,
          beam: {
            id: `r${register}-${shooter.uid}-${target.uid}-${firingDirection}`,
            sourceUid: shooter.uid,
            targetUid: target.uid,
            fromX: shooter.x,
            fromY: shooter.y,
            toX: target.x,
            toY: target.y,
            beamCount: beamDamage
          }
        });
        if (passBudget === 0) break;
        passBudget -= 1;
      }
    }
  }

  for (const target of robots.filter(({ isSuperbot }) => isSuperbot !== undefined)) {
    const shots = hits.filter((hit) => hit.targetUid === target.uid && hit.sourceUid && hit.kind === 'robot-laser');
    shots.sort((left, right) => {
      const priority = (uid: string | null) => PROGRAM_CARDS.find(({ id }) =>
        id === programming.players.find((player) => player.uid === uid)?.registers[register - 1]?.cardId
      )?.priority ?? 0;
      return priority(left.sourceUid) - priority(right.sourceUid);
    });
    if (shots[0]?.sourceUid) target.lastAggressorUid = shots[0].sourceUid;
  }

  const orderedHits = hits
    .map((hit, index) => ({ hit, index }))
    .sort((left, right) => {
      const leftDock = robots.findIndex(({ uid }) => uid === left.hit.targetUid);
      const rightDock = robots.findIndex(({ uid }) => uid === right.hit.targetUid);
      return leftDock - rightDock || left.index - right.index;
    })
    .map(({ hit }) => hit);
  for (const hit of orderedHits) {
    const target = robots.find(({ uid }) => uid === hit.targetUid);
    if (!target || target.status !== 'active') continue;
    const shooter = hit.sourceUid
      ? robots.find(({ uid }) => uid === hit.sourceUid)
      : undefined;
    for (let beam = 0; beam < hit.damage; beam += 1) {
      addTrace(
        trace,
        register,
        hit.sourceUid ?? target.uid,
        null,
        hit.kind,
        hit.kind === 'board-laser'
          ? `A board laser hit ${target.name} at (${target.x},${target.y}).`
          : `${shooter?.name ?? 'A robot'} fired through clear line of sight and hit ${target.name}.`
      );
    }
  }
  const laserTrace = trace.slice(traceStart);
  const damageSteps: LaserDamageStep[] = [];
  const shieldedDirectionsByUid = new Map<string, Set<Direction>>();
  let damageOrdinal = 0;
  for (const hit of orderedHits) {
    const target = robots.find(({ uid }) => uid === hit.targetUid);
    if (!target || target.status !== 'active') continue;
    for (let point = 1; point <= hit.damage; point += 1) {
      if (target.status !== 'active') break;
      damageOrdinal += 1;
      const decisionId = `r${register}-damage-${String(damageOrdinal).padStart(2, '0')}-${target.uid}`;
      const shieldedDirections = shieldedDirectionsByUid.get(target.uid) ?? new Set();
      if (
        target.poweredDown &&
        target.options.some(({ cardId }) => cardId === 'power-down-shield') &&
        !shieldedDirections.has(hit.direction)
      ) {
        shieldedDirections.add(hit.direction);
        shieldedDirectionsByUid.set(target.uid, shieldedDirections);
        const damageTraceStart = trace.length;
        addTrace(
          trace,
          register,
          target.uid,
          null,
          'option-damage-prevented',
          `${target.name}'s power-down shield prevented one damage arriving from the ${opposite[hit.direction]}.`
        );
        damageSteps.push({
          robots: cloneRaceRobots(robots),
          trace: trace.slice(damageTraceStart)
        });
        continue;
      }
      const damageTraceStart = trace.length;
      const pendingOptionDecision = resolveOptionDamage(
        robots,
        target,
        register,
        trace,
        programming,
        optionDeck,
        optionDecisions,
        decisionId,
        `Laser damage ${point} of ${hit.damage}`
      );
      if (pendingOptionDecision) {
        damageSteps.push({
          robots: cloneRaceRobots(robots),
          trace: trace.slice(damageTraceStart)
        });
        return {
          laserTrace,
          laserBeams: [
            ...weaponBeams,
            ...orderedHits.flatMap(({ beam }) => (beam ? [beam] : []))
          ],
          damageSteps,
          pendingOptionDecision
        };
      }
      damageSteps.push({
        robots: cloneRaceRobots(robots),
        trace: trace.slice(damageTraceStart)
      });
    }
    if (hit.pushDirection && target.status === 'active') {
      const pushTraceStart = trace.length;
      translateOneCell(
        robots,
        target,
        hit.pushDirection,
        1,
        register,
        null,
        trace,
        'weapon',
        course
      );
      damageSteps.push({
        robots: cloneRaceRobots(robots),
        trace: trace.slice(pushTraceStart)
      });
    }
  }
  return {
    laserTrace,
    laserBeams: [
      ...weaponBeams,
      ...orderedHits.flatMap(({ beam }) => (beam ? [beam] : []))
    ],
    damageSteps,
    pendingOptionDecision: null,
    programOverrides: weaponProgramOverrides,
    programCardsConsumed
  };
}

export function resolveFlagsAndArchives(
  robots: RaceRobotPosition[],
  register: number,
  trace: ResolutionTraceEntry[],
  cells: readonly BoardCell[] = defaultCourseCells,
  flags: readonly { number: number; x: number; y: number }[] = defaultCourse.course.flags,
  course: CompiledCourse = defaultCourse,
  rules: ScenarioResolutionRules = scenarioResolutionRules(course.course),
  optionDeck?: OptionDeckState
): string[] {
  const finishers: string[] = [];
  for (const robot of robots) {
    if (robot.status !== 'active') continue;
    const occupiedFlag = flags.find(({ x, y }) => x === robot.x && y === robot.y);
    const touchedFlag =
      occupiedFlag ??
      (hasMechanicalArm(robot)
        ? flags.find(({ x, y }) => mechanicalArmReaches(robot, x, y, course))
        : undefined);
    const repair = elementAt(cells, robot.x, robot.y, 'repair') as
      | Extract<BoardElement, { kind: 'repair' }>
      | undefined;
    // Mechanical Arm can touch an adjacent feature, but the robot does not
    // occupy that feature's square. Archive movement requires occupation.
    if (occupiedFlag || repair) {
      robot.archive = { x: robot.x, y: robot.y };
      if (course.course.specialRules.some(({ kind }) => kind === 'moving-flags')) {
        if (occupiedFlag) robot.archiveFlag = occupiedFlag.number;
        else delete robot.archiveFlag;
      }
      addTrace(
        trace,
        register,
        robot.uid,
        null,
        'archive-updated',
        `${robot.name} moved its Archive marker to (${robot.x},${robot.y}).`
      );
    }
    if (course.course.specialRules.some(({ kind }) => kind === 'toggle-flag-control' || kind === 'capture-the-flag')) continue;
    if (!touchedFlag || touchedFlag.number !== robot.nextFlag || robot.isSuperbot === false || robot.role === 'blocker') continue;
    robot.touchedFlags.push(touchedFlag.number);
    const finalFlag = Math.max(...(course.course.specialRules.some(({ kind }) => kind === 'moving-flags') ? playableCourse(course.course.id).flags : flags).map(({ number }) => number));
    robot.nextFlag = touchedFlag.number === finalFlag ? null : touchedFlag.number + 1;
    if (robot.teamId && course.course.specialRules.some(({ kind }) => kind === 'team-shared-flag-progress')) {
      for (const teammate of robots.filter(({ teamId }) => teamId === robot.teamId)) {
        teammate.touchedFlags = [...robot.touchedFlags];
        teammate.nextFlag = robot.nextFlag;
      }
    }
    addTrace(
      trace,
      register,
      robot.uid,
      null,
      'flag-touched',
      `${robot.name} touched Flag ${touchedFlag.number} in order${
        robot.nextFlag ? `; Flag ${robot.nextFlag} is next` : ''
      }.`
    );
    if (robot.nextFlag === null) finishers.push(robot.uid);
    for (let draw = 0; draw < rules.flag.awardOptions; draw += 1) {
      const option = optionDeck ? drawOption(optionDeck) : null;
      if (!option) continue;
      robot.options.push(option);
      addTrace(
        trace,
        register,
        robot.uid,
        null,
        'option-drawn',
        `${robot.name} drew ${option.cardId.replaceAll('-', ' ')} for touching Flag ${touchedFlag.number}.`
      );
    }
  }
  return finishers;
}

export function resolveRepairCleanup(
  robots: RaceRobotPosition[],
  trace: ResolutionTraceEntry[],
  cells: readonly BoardCell[] = defaultCourseCells,
  optionDeck?: OptionDeckState,
  powerDownAllowed = true,
  course: CompiledCourse = defaultCourse,
  rules: ScenarioResolutionRules = scenarioResolutionRules(course.course)
) {
  for (const robot of robots) {
    if (robot.status !== 'active') continue;
    const occupiedRepairCell = cells.find(
      (cell) =>
        cell.x === robot.x &&
        cell.y === robot.y &&
        cell.elements.some(({ kind }) => kind === 'repair')
    );
    const repairCell =
      occupiedRepairCell ??
      (hasMechanicalArm(robot)
        ? cells.find(
            (cell) =>
              cell.elements.some(({ kind }) => kind === 'repair') &&
              mechanicalArmReaches(robot, cell.x, cell.y, course)
          )
        : undefined);
    const repair = repairCell?.elements.find(({ kind }) => kind === 'repair') as
      | Extract<BoardElement, { kind: 'repair' }>
      | undefined;
    const flag = course.course.flags.find(({ x, y }) => x === robot.x && y === robot.y ||
      hasMechanicalArm(robot) && mechanicalArmReaches(robot, x, y, course));
    if (flag) {
      for (let draw = 0; draw < rules.flag.awardOptions; draw += 1) {
        const option = optionDeck ? drawOption(optionDeck) : null;
        if (!option) continue;
        robot.options.push(option);
        addTrace(trace, 6, robot.uid, null, 'option-drawn',
          `${robot.name} drew ${option.cardId.replaceAll('-', ' ')} for ending the turn at Flag ${flag.number}.`);
      }
    }
    if (!repair && !flag) continue;
    if (!rules.repair.awardOptions) {
      const priorDamage = robot.damage;
      robot.damage = Math.max(0, robot.damage - 1);
      addTrace(
        trace,
        6,
        robot.uid,
        null,
        'repair',
        `${robot.name} repaired from ${priorDamage} to ${robot.damage} damage at ` +
          `${repairCell ? '' : `Flag ${flag!.number} `}(${repairCell?.x ?? flag!.x},${repairCell?.y ?? flag!.y})${
            occupiedRepairCell || (flag?.x === robot.x && flag?.y === robot.y)
              ? '' : ' using Mechanical Arm'
          }.`
      );
      const retainedRegisters = new Set(lockedRegisterNumbersForDamage(robot.damage));
      const unlocked = robot.lockedRegisters.filter(
        ({ register }) => !retainedRegisters.has(register)
      );
      robot.lockedRegisters = robot.lockedRegisters.filter(({ register }) =>
        retainedRegisters.has(register)
      );
      for (const { register, cardId } of unlocked) {
        addTrace(
          trace,
          6,
          robot.uid,
          null,
          'register-unlocked',
          `${robot.name} unlocked register ${register} and discarded ${cardId}.`
        );
      }
    }
    const optionDraws = !repair ? 0 : rules.repair.awardOptions
      ? (repair.option ? rules.repair.crossedOptions : rules.repair.singleOptions)
      : repair.option
        ? 1
        : 0;
    for (let draw = 0; draw < optionDraws; draw += 1) {
      robot.pendingOptionDraws += 1;
      const option = optionDeck ? drawOption(optionDeck) : null;
      if (option) {
        robot.options.push(option);
        robot.pendingOptionDraws -= 1;
        addTrace(
          trace,
          6,
          robot.uid,
          null,
          'option-drawn',
          `${robot.name} drew ${option.cardId.replaceAll('-', ' ')} face up.`
        );
      }
    }
  }
  for (const robot of robots) {
    if (
      powerDownAllowed &&
      robot.status === 'active' &&
      robot.options.some(({ cardId }) => cardId === 'circuit-breaker') &&
      applyOptionEffect('circuit-breaker', { damage: robot.damage }).forcePowerDown
    ) {
      robot.powerDownNextTurn = true;
      addTrace(
        trace,
        6,
        robot.uid,
        null,
        'option-effect',
        `${robot.name}'s circuit breaker forced power down next turn.`
      );
    }
  }
}

export function createRaceSummary(
  robots: readonly RaceRobotPosition[],
  winnerUids: readonly string[],
  runnersUpUids: readonly string[]
): RaceSummary {
  return Object.freeze({
    winnerUids: Object.freeze([...winnerUids]),
    runnersUpUids: Object.freeze([...runnersUpUids]),
    standings: Object.freeze(
      robots.map((robot) =>
        Object.freeze({
          uid: robot.uid,
          touchedFlags: Object.freeze([...robot.touchedFlags]),
          lives: robot.lives,
          damage: robot.damage,
          status: robot.status
        })
      )
    )
  });
}

function nextDestroyedRobot(robots: readonly RaceRobotPosition[]) {
  return [...robots]
    .filter(({ status, reentryWaitTurns }) => status === 'destroyed' && !reentryWaitTurns)
    .sort(
      (left, right) =>
        (left.destructionOrder ?? Number.MAX_SAFE_INTEGER) -
        (right.destructionOrder ?? Number.MAX_SAFE_INTEGER)
    )[0];
}

function nextOptionLossRobot(robots: readonly RaceRobotPosition[]) {
  return [...robots]
    .filter(({ optionLossPending }) => optionLossPending)
    .sort(
      (left, right) =>
        (left.destructionOrder ?? Number.MAX_SAFE_INTEGER) -
        (right.destructionOrder ?? Number.MAX_SAFE_INTEGER)
    )[0];
}

function updateResolutionPhase(resolution: ProgramResolution) {
  if (resolution.winnerUids.length > 0) {
    resolution.nextReentryUid = null;
    resolution.phase = 'race-finished';
    return;
  }
  const optionLoss = nextOptionLossRobot(resolution.robots);
  resolution.nextOptionChoiceUid = optionLoss?.uid ?? null;
  if (optionLoss) {
    resolution.nextReentryUid = null;
    resolution.phase = 'awaiting-option';
    return;
  }
  resolution.nextOptionChoiceUid = null;
  const next = nextDestroyedRobot(resolution.robots);
  resolution.nextReentryUid = next?.uid ?? null;
  resolution.phase = next ? 'awaiting-reentry' : 'turn-complete';
}

function hasRobotInLineOfSight(
  robots: readonly RaceRobotPosition[],
  x: number,
  y: number,
  facing: Direction,
  course: CompiledCourse = defaultCourse
) {
  let cursorX = x;
  let cursorY = y;
  const [dx, dy] = steps[facing];
  for (let distance = 1; distance <= 3; distance += 1) {
    if (movementBlockedByWall(cursorX, cursorY, facing, course)) return false;
    cursorX += dx;
    cursorY += dy;
    if (activeRobotAt(robots, cursorX, cursorY)) return true;
  }
  return false;
}

function reentryBand(
  archive: { x: number; y: number },
  radius: number
) {
  const cells: { x: number; y: number }[] = [];
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
      cells.push({ x: archive.x + dx, y: archive.y + dy });
    }
  }
  return cells;
}

function legalReentryChoicesInBand(
  resolution: ProgramResolution,
  archive: { x: number; y: number },
  radius: number,
  course: CompiledCourse
) {
  return reentryBand(archive, radius)
    .filter(
      ({ x, y }) =>
        courseContains(x, y, course) &&
        !courseHasPit(x, y, course) &&
        !activeRobotAt(resolution.robots, x, y)
    )
    .flatMap(({ x, y }) =>
      directionOrder
        .filter(
          (facing) => !hasRobotInLineOfSight(resolution.robots, x, y, facing, course)
        )
        .map((facing) => ({ x, y, facing }))
    );
}

export function legalReentryChoices(
  resolution: ProgramResolution,
  uid: string
): ReentryChoice[] {
  if (resolution.nextReentryUid !== uid) return [];
  const robot = resolution.robots.find((candidate) => candidate.uid === uid);
  if (!robot || robot.status !== 'destroyed') return [];
  const course = resolutionCourse(resolution);
  if (robot.homeBoardId) {
    return captureDeploymentCells(robot.homeBoardId)
      .filter(({ x, y }) => !activeRobotAt(resolution.robots, x, y))
      .flatMap(({ x, y }) => directionOrder.filter((facing) => {
        const [dx, dy] = steps[facing];
        let cx = x, cy = y;
        for (let distance = 1; distance <= 3; distance++) {
          if (movementBlockedByWall(cx, cy, facing, course)) return true;
          cx += dx; cy += dy;
          const visible = activeRobotAt(resolution.robots, cx, cy);
          if (visible) return visible.teamId === robot.teamId;
        }
        return true;
      }).map((facing) => ({ x, y, facing })));
  }
  const archiveOpen =
    courseContains(robot.archive.x, robot.archive.y, course) &&
    !courseHasPit(robot.archive.x, robot.archive.y, course) &&
    !activeRobotAt(resolution.robots, robot.archive.x, robot.archive.y);
  if (archiveOpen) {
    return directionOrder.map((facing) => ({
      x: robot.archive.x,
      y: robot.archive.y,
      facing
    }));
  }

  const maximumRadius = Math.max(
    ...[...course.cells.values()].map(({ x, y }) =>
      Math.max(Math.abs(x - robot.archive.x), Math.abs(y - robot.archive.y))
    )
  );
  for (let radius = 1; radius <= maximumRadius; radius += 1) {
    const choices = legalReentryChoicesInBand(resolution, robot.archive, radius, course);
    if (choices.length > 0) return choices;
  }
  return [];
}

export function applyReentryChoice(
  current: ProgramResolution,
  uid: string,
  choice: ReentryChoice
): ProgramResolution {
  const resolution: ProgramResolution = {
    ...current,
    robots: current.robots.map((robot) => ({
      ...robot,
      archive: { ...robot.archive },
      options: robot.options.map((option) => ({ ...option })),
      lockedRegisters: robot.lockedRegisters.map((locked) => ({ ...locked })),
      touchedFlags: [...robot.touchedFlags]
    })),
    trace: [...current.trace],
    optionDeck: cloneOptionDeck(current.optionDeck)
  };
  const legal = legalReentryChoices(resolution, uid);
  if (!legal.some(({ x, y, facing }) => x === choice.x && y === choice.y && facing === choice.facing)) {
    return current;
  }
  const robot = resolution.robots.find((candidate) => candidate.uid === uid)!;
  robot.x = choice.x;
  robot.y = choice.y;
  robot.facing = choice.facing;
  const reentryDamage = robot.captured || robot.superiorArchivePending ? 0 : 2;
  delete robot.captured;
  robot.damage += reentryDamage;
  robot.superiorArchivePending = false;
  robot.powerDownNextTurn = Boolean(choice.poweredDown && robot.powerDownNextTurn);
  robot.poweredDown = false;
  robot.status = 'active';
  addTrace(
    resolution.trace,
    6,
    uid,
    null,
    'reentered',
    `${robot.name} re-entered at (${robot.x},${robot.y}) facing ${robot.facing} with ` +
      `${robot.damage} damage.`
  );
  updateResolutionPhase(resolution);
  const next = nextDestroyedRobot(resolution.robots);
  if (next) {
    addTrace(
      resolution.trace,
      6,
      next.uid,
      null,
      'reentry-required',
      `${next.name} must choose a legal re-entry cell and facing.`
    );
  }
  return resolution;
}

export function applyOptionLossChoice(
  current: ProgramResolution,
  uid: string,
  cardId: OptionCardId
): ProgramResolution {
  if (current.nextOptionChoiceUid !== uid) return current;
  const resolution: ProgramResolution = {
    ...current,
    robots: current.robots.map((robot) => ({
      ...robot,
      archive: { ...robot.archive },
      options: robot.options.map((option) => ({ ...option })),
      lockedRegisters: robot.lockedRegisters.map((locked) => ({ ...locked })),
      touchedFlags: [...robot.touchedFlags]
    })),
    trace: [...current.trace],
    optionDeck: cloneOptionDeck(current.optionDeck)
  };
  const robot = resolution.robots.find((candidate) => candidate.uid === uid);
  if (
    !robot ||
    !robot.optionLossPending ||
    !discardOwnedOption(robot.options, resolution.optionDeck, cardId)
  ) {
    return current;
  }
  robot.optionLossPending = false;
  addTrace(
    resolution.trace,
    6,
    uid,
    null,
    'option-loss',
    `${robot.name} discarded ${cardId.replaceAll('-', ' ')} after being destroyed.`
  );
  updateResolutionPhase(resolution);
  return resolution;
}

export function createRaceRobotPositions(setup: RaceSetup): RaceRobotPosition[] {
  return setup.players.map((player) => ({
    uid: player.uid,
    ...(playableCourse(setup.courseId).specialRules.some(({ kind }) => kind === 'toggle-flag-control') ? { reentryDelay: true } : {}),
    name: player.name,
    robotId: player.robotId,
    ...(player.ownerUid ? { ownerUid: player.ownerUid, role: player.role } : {}),
    ...(setup.capture && player.teamId ? { homeBoardId: setup.capture.homeBoards[player.teamId] } : {}),
    ...(player.teamId ? { teamId: player.teamId } : {}),
    ...(player.isSuperbot !== undefined ? { isSuperbot: player.isSuperbot } : {}),
    x: player.position.x,
    y: player.position.y,
    facing: player.facing,
    archive: { ...player.archive },
    lives: player.lives,
    damage: setup.startingDamage,
    lockedRegisters: [],
    touchedFlags: [],
    nextFlag: 1,
    pendingOptionDraws: 0,
    options: [],
    poweredDown: false,
    powerDownNextTurn: false,
    status: 'active',
    destructionOrder: null,
    optionLossPending: false,
    superiorArchivePending: false
  }));
}

export function beginNextTurnPowerDowns(
  current: readonly RaceRobotPosition[]
): RaceRobotPosition[] {
  return current.map((robot) => {
    const next = {
      ...robot,
      archive: { ...robot.archive },
      options: robot.options.map((option) => ({ ...option })),
      lockedRegisters: robot.lockedRegisters.map((locked) => ({ ...locked })),
      touchedFlags: [...robot.touchedFlags]
    };
    if (next.reentryWaitTurns) next.reentryWaitTurns -= 1;
    if (next.status !== 'active') return next;
    if (next.powerDownNextTurn) {
      next.poweredDown = true;
      next.powerDownNextTurn = false;
      next.damage = 0;
      next.lockedRegisters = [];
    } else {
      next.poweredDown = false;
    }
    return next;
  });
}

export function resolveProgrammedTurn(
  programming: ProgrammingState,
  setup: RaceSetup,
  initialRobots = createRaceRobotPositions(setup),
  initialOptionDeck?: OptionDeckState,
  optionPlans: Readonly<Record<string, OptionTurnPlan>> = {},
  optionDecisions: Readonly<Record<string, OptionDecision>> = {},
  priorScenario?: ScenarioState
): ProgramResolution | null {
  if (programming.phase !== 'programmed') return null;
  const baseCourse = compilePlayableCourse(setup.courseId, undefined, setup.legacyFactoryLayout);
  const hasWorldState = baseCourse.course.specialRules.some(({ kind }) =>
    ['moving-flags', 'rotate-board-on-flag', 'capture-the-flag', 'toggle-flag-control'].includes(kind)
  );
  const initialScenario = priorScenario ?? (hasWorldState ? {
    flags: baseCourse.course.flags.map((flag) => ({ ...flag,
      ...(setup.capture ? { teamId: Object.entries(setup.capture.homeBoards).find(([, board]) => board === baseCourse.cells.get(`${flag.x},${flag.y}`)?.boardInstanceId)?.[0] } : {}) })), boardRotations: {}, flagControl: {}
  } : undefined);
  const scenario = initialScenario ? cloneScenario(initialScenario) : undefined;
  let course = compilePlayableCourse(setup.courseId, scenario, setup.legacyFactoryLayout);
  const scenarioRules = scenarioResolutionRules(course.course);
  let courseCells: BoardCell[] = [...course.cells.values()];
  let flags = course.course.flags;
  const robots = initialRobots.map((robot) => ({
    ...robot,
    archive: { ...robot.archive },
    options: robot.options.map((option) => ({ ...option })),
    lockedRegisters: robot.lockedRegisters.map((locked) => ({ ...locked })),
    touchedFlags: [...robot.touchedFlags]
  }));
  const optionDeck = cloneOptionDeck(
    initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
  );
  const trace: ResolutionTraceEntry[] = [];
  const playback: ProgramPlayback = {
    initialRobots: cloneRaceRobots(robots),
    frames: []
  };
  const cards = new Map(PROGRAM_CARDS.map((card) => [card.id, card]));
  const programOverrides = new Map<string, ProgramCard['id']>();
  const radioControllers = new Map<string, string>();
  const resolutionProgramDrawPile = [...programming.drawPile];

  for (const setupPlayer of setup.players) {
    const decisionId = recompileDecisionId(programming.turnNumber, setupPlayer.uid);
    if (!optionDecisions[decisionId]) continue;
    const robot = robots.find(({ uid }) => uid === setupPlayer.uid);
    if (!robot || robot.status !== 'active') continue;
    const pendingOptionDecision = resolveOptionDamage(
      robots,
      robot,
      1,
      trace,
      programming,
      optionDeck,
      optionDecisions,
      decisionId,
      'Recompile damage'
    );
    if (pendingOptionDecision) {
      return {
        courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
        turnNumber: programming.turnNumber,
        phase: 'awaiting-option-decision',
        robots,
        trace,
        optionDeck,
        nextOptionChoiceUid: null,
        pendingOptionDecision,
        nextReentryUid: null,
        winnerUids: [],
        runnersUpUids: [],
        summary: null,
        playback,
        initialOptionDeck: cloneOptionDeck(
          initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
        )
      };
    }
  }
  const effectiveOptionPlans: Record<string, OptionTurnPlan> = Object.fromEntries(
    robots.map(({ uid }) => [
      uid,
      {
        kind: 'option-plan' as const,
        activations: optionPlanFor(optionPlans, uid).activations.filter(
          ({ cardId }) => cardId !== 'gyroscopic-stabilizer'
        )
      }
    ])
  );

  for (const robot of robots.filter(
    ({ status, options }) =>
      status === 'active' && options.some(({ cardId }) => cardId === 'conditional-program')
  )) {
    const player = programming.players.find(({ uid }) => uid === robot.uid);
    const storedByAnotherOption = new Set(
      Object.values(optionDecisions).flatMap((decision) =>
        decision.uid === robot.uid &&
        decision.choiceId.startsWith('store:') &&
        decision.decisionId !==
          `turn-${programming.turnNumber}-conditional-program-store-${robot.uid}`
          ? [decision.choiceId.slice('store:'.length)]
          : []
      )
    );
    const unusedCards = (player?.unusedCardIds ?? []).flatMap((cardId) => {
      const programCard = cards.get(cardId);
      return programCard && !storedByAnotherOption.has(cardId) ? [programCard] : [];
    });
    const conditional = robot.options.find(
      ({ cardId }) => cardId === 'conditional-program'
    )!;
    conditional.storedProgramCardId = null;
    if (unusedCards.length === 0) continue;
    const decisionId = `turn-${programming.turnNumber}-conditional-program-store-${robot.uid}`;
    const decision = optionDecisions[decisionId];
    const validChoiceIds = new Set([
      'decline',
      ...unusedCards.map(({ id }) => `store:${id}`)
    ]);
    if (
      !decision ||
      decision.uid !== robot.uid ||
      !validChoiceIds.has(decision.choiceId)
    ) {
      addTrace(
        trace,
        1,
        robot.uid,
        null,
        'option-decision-required',
        `${robot.name} may store one unused Program on Conditional Program.`
      );
      return {
        courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
        turnNumber: programming.turnNumber,
        phase: 'awaiting-option-decision',
        robots,
        trace,
        optionDeck,
        nextOptionChoiceUid: null,
        pendingOptionDecision: {
          decisionId,
          uid: robot.uid,
          cardId: 'conditional-program',
          timing: 'programming',
          register: 1,
          heading: 'Store Conditional Program?',
          prompt: 'Choose one unused Program card to hold face down for this turn.',
          tabletopPrompt: 'Choose a Program card for Conditional Program',
          choices: [
            ...unusedCards.map((programCard) => ({
              id: `store:${programCard.id}`,
              label: `Store ${programCard.action} ${programCard.priority}`,
              description: 'Hold this unused card for possible substitution this turn.',
              cardId: 'conditional-program' as const
            })),
            {
              id: 'decline',
              label: 'Store no card',
              description: 'Do not use Conditional Program this turn.'
            }
          ]
        },
        nextReentryUid: null,
        winnerUids: [],
        runnersUpUids: [],
        summary: null,
        playback,
        initialOptionDeck: cloneOptionDeck(
          initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
        )
      };
    }
    if (decision.choiceId.startsWith('store:')) {
      conditional.storedProgramCardId = decision.choiceId.slice('store:'.length);
      addTrace(
        trace,
        1,
        robot.uid,
        null,
        'option-decision-resolved',
        `${robot.name} stored ${conditional.storedProgramCardId} on Conditional Program.`
      );
    } else {
      addTrace(
        trace,
        1,
        robot.uid,
        null,
        'option-decision-resolved',
        `${robot.name} stored no card on Conditional Program.`
      );
    }
  }

  for (const robot of robots.filter(
    ({ status, options }) =>
      status === 'active' && options.some(({ cardId }) => cardId === 'flywheel')
  )) {
    const player = programming.players.find(({ uid }) => uid === robot.uid);
    const decisionId = `turn-${programming.turnNumber}-flywheel-store-${robot.uid}`;
    const storedByAnotherOption = new Set(
      Object.values(optionDecisions).flatMap((decision) =>
        decision.uid === robot.uid &&
        decision.choiceId.startsWith('store:') &&
        decision.decisionId !== decisionId
          ? [decision.choiceId.slice('store:'.length)]
          : []
      )
    );
    const movementCards = (player?.unusedCardIds ?? []).flatMap((cardId) => {
      const programCard = cards.get(cardId);
      return programCard &&
        ['move-1', 'move-2', 'move-3', 'back-up'].includes(programCard.action) &&
        !storedByAnotherOption.has(cardId)
        ? [programCard]
        : [];
    });
    const flywheel = robot.options.find(({ cardId }) => cardId === 'flywheel')!;
    flywheel.storedProgramCardId = null;
    if (movementCards.length === 0) continue;
    const decision = optionDecisions[decisionId];
    const validChoiceIds = new Set([
      'decline',
      ...movementCards.map(({ id }) => `store:${id}`)
    ]);
    if (
      !decision ||
      decision.uid !== robot.uid ||
      !validChoiceIds.has(decision.choiceId)
    ) {
      addTrace(
        trace,
        1,
        robot.uid,
        null,
        'option-decision-required',
        `${robot.name} may store one unused movement Program on Flywheel.`
      );
      return {
        courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
        turnNumber: programming.turnNumber,
        phase: 'awaiting-option-decision',
        robots,
        trace,
        optionDeck,
        nextOptionChoiceUid: null,
        pendingOptionDecision: {
          decisionId,
          uid: robot.uid,
          cardId: 'flywheel',
          timing: 'programming',
          register: 1,
          heading: 'Store a Flywheel card?',
          prompt: 'Choose one unused movement Program to add to a later hand.',
          tabletopPrompt: 'Choose a movement Program for Flywheel',
          choices: [
            ...movementCards.map((programCard) => ({
              id: `store:${programCard.id}`,
              label: `Store ${programCard.action} ${programCard.priority}`,
              description: 'Reserve this movement card for your next hand.',
              cardId: 'flywheel' as const
            })),
            {
              id: 'decline',
              label: 'Store no card',
              description: 'Do not store a movement card this turn.'
            }
          ]
        },
        nextReentryUid: null,
        winnerUids: [],
        runnersUpUids: [],
        summary: null,
        playback,
        initialOptionDeck: cloneOptionDeck(
          initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
        )
      };
    }
    if (decision.choiceId.startsWith('store:')) {
      flywheel.storedProgramCardId = decision.choiceId.slice('store:'.length);
      addTrace(
        trace,
        1,
        robot.uid,
        null,
        'option-decision-resolved',
        `${robot.name} stored ${flywheel.storedProgramCardId} on Flywheel for a later hand.`
      );
    } else {
      addTrace(
        trace,
        1,
        robot.uid,
        null,
        'option-decision-resolved',
        `${robot.name} stored no card on Flywheel.`
      );
    }
  }

  for (const robot of robots.filter(
    ({ status, options }) =>
      status === 'active' &&
      options.some(({ cardId }) => cardId === 'gyroscopic-stabilizer')
  )) {
    const decisionId = `turn-${programming.turnNumber}-gyroscopic-stabilizer-${robot.uid}`;
    const decision = optionDecisions[decisionId];
    if (
      !decision ||
      decision.uid !== robot.uid ||
      !['use', 'decline'].includes(decision.choiceId)
    ) {
      addTrace(
        trace,
        1,
        robot.uid,
        null,
        'option-decision-required',
        `${robot.name} must decide whether to stabilize against factory rotations this turn.`
      );
      return {
        courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
        turnNumber: programming.turnNumber,
        phase: 'awaiting-option-decision',
        robots,
        trace,
        optionDeck,
        nextOptionChoiceUid: null,
        pendingOptionDecision: {
          decisionId,
          uid: robot.uid,
          cardId: 'gyroscopic-stabilizer',
          timing: 'before-register',
          register: 1,
          heading: 'Use Gyroscopic Stabilizer?',
          prompt: 'Ignore gear and curving-conveyor rotations throughout this turn?',
          tabletopPrompt: 'Use Gyroscopic Stabilizer for this turn',
          choices: [
            {
              id: 'use',
              label: 'Stabilize this turn',
              description: 'Ignore every gear and curving-conveyor rotation this turn.',
              cardId: 'gyroscopic-stabilizer'
            },
            {
              id: 'decline',
              label: 'Allow factory rotation',
              description: 'Gears and curving conveyors rotate normally.'
            }
          ]
        },
        nextReentryUid: null,
        winnerUids: [],
        runnersUpUids: [],
        summary: null,
        playback,
        initialOptionDeck: cloneOptionDeck(
          initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
        )
      };
    }
    addTrace(
      trace,
      1,
      robot.uid,
      null,
      'option-decision-resolved',
      decision.choiceId === 'use'
        ? `${robot.name} activated gyroscopic stabilizer for this turn.`
        : `${robot.name} left gyroscopic stabilizer inactive this turn.`
    );
    if (decision.choiceId === 'use') {
      effectiveOptionPlans[robot.uid].activations.push({
        cardId: 'gyroscopic-stabilizer',
        register: null,
        mode: 'activate',
        targetUid: null,
        targetOptionId: null
      });
    }
  }

  const abortSwitchUsed = new Set<string>();
  function syncCaptureFlags() {
    if (!scenario || !setup.capture) return;
    for (const robot of robots) {
      if (robot.droppedFlag) {
        const flag = scenario.flags.find(({ number }) => number === robot.droppedFlag!.number)!;
        flag.x = robot.droppedFlag.x; flag.y = robot.droppedFlag.y;
        delete flag.carrierUid;
        delete robot.droppedFlag;
      }
    }
    for (const flag of scenario.flags) {
      const carrier = robots.find(({ carriedFlag, status }) => carriedFlag === flag.number && status === 'active');
      if (carrier) { flag.carrierUid = carrier.uid; flag.x = carrier.x; flag.y = carrier.y; }
      else delete flag.carrierUid;
    }
    refreshScenarioCourse();
  }

  function refreshScenarioCourse() {
    course = compilePlayableCourse(setup.courseId, scenario, setup.legacyFactoryLayout);
    courseCells = [...course.cells.values()];
    flags = course.course.flags;
    for (const robot of robots) {
      const flag = scenario?.flags.find(({ number, offBoard }) => number === robot.archiveFlag && !offBoard);
      if (flag) robot.archive = { x: flag.x, y: flag.y };
    }
  }

  function moveScenarioFlags(register: number, express: boolean) {
    if (!scenario || !course.course.specialRules.some(({ kind }) => kind === 'moving-flags')) return;
    const activeFlags = scenario.flags.filter(({ offBoard }) => !offBoard);
    const flagRobots = activeFlags.map((flag): RaceRobotPosition => ({
      ...robots[0], uid: `flag-${flag.number}`, name: `Flag ${flag.number}`,
      x: flag.x, y: flag.y, facing: 'north', damage: 0, lives: 1, status: 'active',
      options: [], lockedRegisters: [], touchedFlags: [], archive: { x: flag.x, y: flag.y },
      isSuperbot: undefined, lastAggressorUid: undefined
    }));
    resolveConveyorSubstep(flagRobots, register, [], express, courseCells, {}, course);
    activeFlags.forEach((flag, index) => {
      const moved = flagRobots[index];
      if (moved.status !== 'active') {
        flag.offBoard = true;
        addTrace(trace, register, moved.uid, null, 'option-effect', `Flag ${flag.number} fell off the course and will return next register.`);
      } else if (moved.x !== flag.x || moved.y !== flag.y) {
        flag.x = moved.x; flag.y = moved.y;
        addTrace(trace, register, moved.uid, null, express ? 'express-conveyor' : 'conveyor', `Flag ${flag.number} moved to (${flag.x},${flag.y}).`);
      }
    });
    refreshScenarioCourse();
  }

  for (let register = 1; register <= 5; register += 1) {
    if (scenario && course.course.specialRules.some(({ kind }) => kind === 'moving-flags')) {
      for (const flag of scenario.flags.filter(({ offBoard }) => offBoard)) {
        const home = baseCourse.course.flags.find(({ number }) => number === flag.number)!;
        Object.assign(flag, home); delete flag.offBoard;
        addTrace(trace, register, `flag-${flag.number}`, null, 'option-effect', `Flag ${flag.number} returned to its starting space.`);
      }
      refreshScenarioCourse();
    }

    for (const robot of robots.filter(
      ({ uid, status, options }) =>
        status === 'active' &&
        !abortSwitchUsed.has(uid) &&
        options.some(({ cardId }) => cardId === 'abort-switch')
    )) {
      const decisionId = `r${register}-before-${robot.uid}-abort-switch`;
      const decision = optionDecisions[decisionId];
      if (
        !decision ||
        decision.uid !== robot.uid ||
        !['use', 'decline'].includes(decision.choiceId)
      ) {
        addTrace(
          trace,
          register,
          robot.uid,
          null,
          'option-decision-required',
          `${robot.name} must decide whether to abort before register ${register}.`
        );
        return {
          courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
          turnNumber: programming.turnNumber,
          phase: 'awaiting-option-decision',
          robots,
          trace,
          optionDeck,
          nextOptionChoiceUid: null,
          pendingOptionDecision: {
            decisionId,
            uid: robot.uid,
            cardId: 'abort-switch',
            timing: 'before-register',
            register: register as RegisterNumber,
            heading: 'Use Abort Switch?',
            prompt: `Replace registers ${register}-5 with top-deck Program cards?`,
            tabletopPrompt: `Use Abort Switch before register ${register}`,
            choices: [
              {
                id: 'use',
                label: 'Abort remaining Program',
                description: 'Replace this and every later register from the Program deck.',
                cardId: 'abort-switch'
              },
              {
                id: 'decline',
                label: 'Keep programmed cards',
                description: 'Keep Abort Switch available before the next register.'
              }
            ]
          },
          nextReentryUid: null,
          winnerUids: [],
          runnersUpUids: [],
          summary: null,
          playback,
          initialOptionDeck: cloneOptionDeck(
            initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
          )
        };
      }
      if (decision.choiceId === 'use') {
        for (let replacement = register; replacement <= 5; replacement += 1) {
          const cardId = resolutionProgramDrawPile.shift();
          if (!cardId) break;
          programOverrides.set(`${robot.uid}:${replacement}`, cardId);
        }
        abortSwitchUsed.add(robot.uid);
        addTrace(
          trace,
          register,
          robot.uid,
          null,
          'option-decision-resolved',
          `${robot.name}'s abort switch replaced registers ${register}-5 with top-deck Programs.`
        );
      } else {
        addTrace(
          trace,
          register,
          robot.uid,
          null,
          'option-decision-resolved',
          `${robot.name} kept the programmed card in register ${register}.`
        );
      }
    }
    for (const robot of robots.filter(
      ({ status, options }) =>
        status === 'active' &&
        options.some(
          ({ cardId, storedProgramCardId }) =>
            cardId === 'conditional-program' && storedProgramCardId
        )
    )) {
      const conditional = robot.options.find(
        ({ cardId }) => cardId === 'conditional-program'
      )!;
      const storedCardId = conditional.storedProgramCardId as ProgramCard['id'];
      const storedCard = cards.get(storedCardId);
      if (!storedCard) continue;
      const decisionId = `r${register}-before-${robot.uid}-conditional-program`;
      const decision = optionDecisions[decisionId];
      if (
        !decision ||
        decision.uid !== robot.uid ||
        !['use', 'decline'].includes(decision.choiceId)
      ) {
        addTrace(
          trace,
          register,
          robot.uid,
          null,
          'option-decision-required',
          `${robot.name} must decide whether to substitute Conditional Program before register ${register}.`
        );
        return {
          courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
          turnNumber: programming.turnNumber,
          phase: 'awaiting-option-decision',
          robots,
          trace,
          optionDeck,
          nextOptionChoiceUid: null,
          pendingOptionDecision: {
            decisionId,
            uid: robot.uid,
            cardId: 'conditional-program',
            timing: 'before-register',
            register: register as RegisterNumber,
            heading: 'Substitute Conditional Program?',
            prompt:
              `Replace register ${register} with stored ${storedCard.action} ` +
              `${storedCard.priority}?`,
            tabletopPrompt: `Use Conditional Program in register ${register}`,
            choices: [
              {
                id: 'use',
                label: 'Substitute stored card',
                description: 'Discard the programmed card and reveal the stored card instead.',
                cardId: 'conditional-program'
              },
              {
                id: 'decline',
                label: 'Keep programmed card',
                description: 'Keep the stored card available for a later register.'
              }
            ]
          },
          nextReentryUid: null,
          winnerUids: [],
          runnersUpUids: [],
          summary: null,
          playback,
          initialOptionDeck: cloneOptionDeck(
            initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
          )
        };
      }
      if (decision.choiceId === 'use') {
        programOverrides.set(`${robot.uid}:${register}`, storedCardId);
        conditional.storedProgramCardId = null;
        addTrace(
          trace,
          register,
          robot.uid,
          null,
          'option-decision-resolved',
          `${robot.name} substituted ${storedCard.action} ${storedCard.priority} into register ${register}.`
        );
      } else if (register === 5) {
        conditional.storedProgramCardId = null;
        addTrace(
          trace,
          register,
          robot.uid,
          null,
          'option-decision-resolved',
          `${robot.name} discarded the unused Conditional Program card at turn end.`
        );
      }
    }
    const queue = programming.players
      .map((player) => {
        const cardId =
          programOverrides.get(`${player.uid}:${register}`) ??
          player.registers[register - 1].cardId;
        const card = cardId ? cards.get(cardId) : undefined;
        return card ? { uid: player.uid, card } : null;
      })
      .filter((entry): entry is { uid: string; card: ProgramCard } => entry !== null)
      .sort((left, right) => right.card.priority - left.card.priority);
    for (const [targetUid, controllerUid] of radioControllers) {
      if (!programOverrides.has(`${targetUid}:${register}`)) continue;
      const targetIndex = queue.findIndex(({ uid }) => uid === targetUid);
      if (targetIndex < 0) continue;
      const [targetEntry] = queue.splice(targetIndex, 1);
      const controllerIndex = queue.findIndex(({ uid }) => uid === controllerUid);
      if (controllerIndex < 0) {
        queue.splice(targetIndex, 0, targetEntry);
        continue;
      }
      queue.splice(controllerIndex + 1, 0, targetEntry);
    }
    for (const entry of queue) {
      const cardTraceStart = trace.length;
      const pendingOptionDecision = applyProgramCard(
        robots,
        entry.uid,
        entry.card,
        register,
        trace,
        optionPlanFor(effectiveOptionPlans, entry.uid),
        course,
        optionDecisions,
        programming,
        optionDeck
      );
      if (trace.length === cardTraceStart) continue;
      syncCaptureFlags();
      playback.frames.push({
      ...(scenario ? { scenario: cloneScenario(scenario) } : {}),
        register: register as RegisterNumber,
        stage: 'program-card',
        actorUid: entry.uid,
        cardId: entry.card.id,
        robots: cloneRaceRobots(robots),
        trace: trace.slice(cardTraceStart)
      });
      if (pendingOptionDecision) {
        return {
          courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
          turnNumber: programming.turnNumber,
          phase: 'awaiting-option-decision',
          robots,
          trace,
          optionDeck,
          nextOptionChoiceUid: null,
          pendingOptionDecision,
          nextReentryUid: null,
          winnerUids: [],
          runnersUpUids: [],
          summary: null,
          playback,
          initialOptionDeck: cloneOptionDeck(
            initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
          )
        };
      }
    }

    const expressTraceStart = trace.length;
    resolveExpressConveyors(robots, register, trace, courseCells, effectiveOptionPlans, course);
    moveScenarioFlags(register, true);
    syncCaptureFlags();
      playback.frames.push({
      ...(scenario ? { scenario: cloneScenario(scenario) } : {}),
      register: register as RegisterNumber,
      stage: 'express-conveyors',
      actorUid: null,
      cardId: null,
      robots: cloneRaceRobots(robots),
      trace: trace.slice(expressTraceStart)
    });

    const conveyorTraceStart = trace.length;
    resolveNormalConveyors(robots, register, trace, courseCells, effectiveOptionPlans, course);
    moveScenarioFlags(register, false);
    syncCaptureFlags();
      playback.frames.push({
      ...(scenario ? { scenario: cloneScenario(scenario) } : {}),
      register: register as RegisterNumber,
      stage: 'conveyors',
      actorUid: null,
      cardId: null,
      robots: cloneRaceRobots(robots),
      trace: trace.slice(conveyorTraceStart)
    });

    const pusherTraceStart = trace.length;
    resolvePushers(robots, register, trace, courseCells, effectiveOptionPlans, course);
    syncCaptureFlags();
      playback.frames.push({
      ...(scenario ? { scenario: cloneScenario(scenario) } : {}),
      register: register as RegisterNumber,
      stage: 'pushers',
      actorUid: null,
      cardId: null,
      robots: cloneRaceRobots(robots),
      trace: trace.slice(pusherTraceStart)
    });

    const gearTraceStart = trace.length;
    resolveGears(robots, register, trace, courseCells, effectiveOptionPlans);
    syncCaptureFlags();
      playback.frames.push({
      ...(scenario ? { scenario: cloneScenario(scenario) } : {}),
      register: register as RegisterNumber,
      stage: 'gears',
      actorUid: null,
      cardId: null,
      robots: cloneRaceRobots(robots),
      trace: trace.slice(gearTraceStart)
    });

    const laserRobots = cloneRaceRobots(robots);
    const laserResult = resolveLaserSnapshot(
      robots,
      register,
      trace,
      programming,
      courseCells,
      optionDeck,
      optionDecisions,
      effectiveOptionPlans,
      course,
      resolutionProgramDrawPile
    );
    for (const override of laserResult.programOverrides ?? []) {
      programOverrides.set(`${override.targetUid}:${override.register}`, override.cardId);
      if (override.controllerUid) {
        radioControllers.set(override.targetUid, override.controllerUid);
      }
    }
    resolutionProgramDrawPile.splice(0, laserResult.programCardsConsumed ?? 0);
    if (laserResult.laserTrace.length > 0) {
      syncCaptureFlags();
      playback.frames.push({
      ...(scenario ? { scenario: cloneScenario(scenario) } : {}),
        register: register as RegisterNumber,
        stage: 'lasers',
        actorUid: null,
        cardId: null,
        robots: laserRobots,
        trace: laserResult.laserTrace,
        laserBeams: laserResult.laserBeams
      });
    }
    for (const step of laserResult.damageSteps) {
      syncCaptureFlags();
      playback.frames.push({
      ...(scenario ? { scenario: cloneScenario(scenario) } : {}),
        register: register as RegisterNumber,
        stage: 'laser-damage',
        actorUid: step.trace.at(-1)?.actorUid ?? null,
        cardId: null,
        robots: step.robots,
        trace: step.trace,
        laserBeams: laserResult.laserBeams
      });
    }
    if (laserResult.pendingOptionDecision) {
      return {
        courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
        turnNumber: programming.turnNumber,
        phase: 'awaiting-option-decision',
        robots,
        trace,
        optionDeck,
        nextOptionChoiceUid: null,
        pendingOptionDecision: laserResult.pendingOptionDecision,
        nextReentryUid: null,
        winnerUids: [],
        runnersUpUids: [],
        summary: null,
        playback,
        initialOptionDeck: cloneOptionDeck(
          initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
        )
      };
    }
    const checkpointTraceStart = trace.length;
    if (setup.capture) {
      for (const robot of robots) {
        if (robot.capturePushedByUid && robot.status === 'active' && robots.some(({ uid, status }) => uid === robot.capturePushedByUid && status === 'active')) {
          robot.status = 'destroyed';
          robot.captured = true;
          robot.destructionOrder = Math.max(0, ...robots.map(({ destructionOrder }) => destructionOrder ?? 0)) + 1;
          addTrace(trace, register, robot.uid, null, 'option-effect', `${robot.name} was sent home without losing a Life and will return at turn end.`);
        }
        delete robot.capturePushedByUid;
      }
      syncCaptureFlags();
    }

    const finishers = resolveFlagsAndArchives(
      robots,
      register,
      trace,
      courseCells,
      flags,
      course,
      setup.legacyOptionFlagAwards ? scenarioRules : { ...scenarioRules, flag: { ...scenarioRules.flag, awardOptions: 0 } },
      optionDeck
    );
    if (scenario && setup.capture) {
      for (const robot of robots.filter(({ status }) => status === 'active')) {
        for (const flag of scenario.flags.filter(({ x, y, carrierUid }) => !carrierUid && x === robot.x && y === robot.y)) {
          if (flag.teamId !== robot.teamId && !robot.carriedFlag) {
            robot.carriedFlag = flag.number;
            flag.carrierUid = robot.uid;
            addTrace(trace, register, robot.uid, null, 'flag-touched', `${robot.name} picked up the enemy flag.`);
          } else if (flag.teamId === robot.teamId && course.cells.get(`${robot.x},${robot.y}`)?.boardInstanceId === robot.homeBoardId) {
            const home = baseCourse.course.flags.find(({ number }) => number === flag.number)!;
            if (flag.x !== home.x || flag.y !== home.y) addTrace(trace, register, robot.uid, null, 'flag-touched', `${robot.name} returned the team's flag to its starting space.`);
            flag.x = home.x; flag.y = home.y;
          }
        }
        if (register === 5 && robot.carriedFlag && course.cells.get(`${robot.x},${robot.y}`)?.boardInstanceId === robot.homeBoardId) finishers.push(robot.uid);
      }
      syncCaptureFlags();
    }
    if (scenario && course.course.specialRules.some(({ kind }) => kind === 'toggle-flag-control')) {
      for (const robot of robots.filter(({ status, teamId }) => status === 'active' && teamId)) {
        for (const flag of flags.filter(({ x, y }) => x === robot.x && y === robot.y || hasMechanicalArm(robot) && mechanicalArmReaches(robot, x, y, course))) {
          if (scenario.flagControl[flag.number] !== robot.teamId) {
            scenario.flagControl[flag.number] = robot.teamId!;
            addTrace(trace, register, robot.uid, null, 'flag-touched', `${robot.name} claimed Flag ${flag.number} for ${robot.teamId!.replace('team-', 'Team ')}.`);
          }
        }
      }
      for (const robot of robots) {
        robot.touchedFlags = flags.filter(({ number }) => scenario.flagControl[number] === robot.teamId).map(({ number }) => number);
        robot.nextFlag = null;
        if (robot.touchedFlags.length === flags.length) finishers.push(robot.uid);
      }
    }
    if (course.course.specialRules.some(({ kind }) => kind === 'two-controlled-robots')) {
      const racers = robots.filter(({ role }) => role === 'racer');
      const survivors = racers.filter(({ lives }) => lives > 0);
      if (survivors.length <= 1) finishers.push(...(survivors.length ? survivors : racers).map(({ uid }) => uid));
    }
    if (course.course.specialRules.some(({ kind }) => kind === 'team-elimination')) {
      const survivingTeams = new Set(robots.filter(({ lives }) => lives > 0).map(({ teamId }) => teamId));
      if (survivingTeams.size === 0) finishers.push(...robots.map(({ uid }) => uid));
      if (survivingTeams.size === 1) finishers.push(...robots.filter(({ teamId }) => survivingTeams.has(teamId)).map(({ uid }) => uid));
    }
    if (scenario && finishers.length === 0 && course.course.specialRules.some(({ kind }) => kind === 'rotate-board-on-flag')) {
      for (const robot of robots.filter(({ status }) => status === 'active')) {
        const flag = flags.find(({ x, y }) => x === robot.x && y === robot.y || hasMechanicalArm(robot) && mechanicalArmReaches(robot, x, y, course));
        if (!flag) continue;
        const instanceId = course.cells.get(`${robot.x},${robot.y}`)!.boardInstanceId;
        const heads = createPrng(`${setup.scenarioSeed}:turn-${programming.turnNumber}:r${register}:dock-${setup.players.findIndex(({ uid }) => uid === robot.uid)}:flag-${flag.number}`)() < 0.5;
        addTrace(trace, register, robot.uid, null, 'option-effect', `${robot.name} flipped ${heads ? 'heads: the board rotates clockwise' : 'tails: the board stays in place'}.`);
        if (heads) scenario.boardRotations[instanceId] = (((scenario.boardRotations[instanceId] ?? 0) + 1) % 4) as 0 | 1 | 2 | 3;
      }
      refreshScenarioCourse();
      for (const robot of robots.filter(({ status }) => status === 'active')) {
        if (courseHasPit(robot.x, robot.y, course)) destroyRobot(robots, robot, 'pit', register, null, trace);
      }
    }
    if (scenario && trace.length > checkpointTraceStart) {
      syncCaptureFlags();
      playback.frames.push({ register: register as RegisterNumber, stage: 'checkpoints', actorUid: null, cardId: null,
        robots: cloneRaceRobots(robots), trace: trace.slice(checkpointTraceStart), scenario: cloneScenario(scenario) });
    }
    if (finishers.length > 0) {
      const winningTeams = new Set(finishers.map((uid) => robots.find((robot) => robot.uid === uid)?.teamId).filter(Boolean));
      const winnerUids = winningTeams.size
        ? robots.filter(({ teamId }) => teamId && winningTeams.has(teamId)).map(({ uid }) => uid)
        : finishers;
      const runnersUpUids: string[] = [];
      const winnerNames = winnerUids.map(
        (uid) => robots.find((robot) => robot.uid === uid)!.name
      );
      addTrace(
        trace,
        register,
        winnerUids[0],
        null,
        'winner',
        winningTeams.size > 0
          ? `${winnerNames.join(' and ')} won for ${[...winningTeams].map((id) => id!.replace('team-', 'Team ')).join(' and ')}.`
          : winnerNames.length === 1
          ? `${winnerNames[0]} touched the final Flag in order and won the race.`
          : `${winnerNames.join(' and ')} touched the final Flag simultaneously and tied for the win.`
      );
      return {
        courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
        turnNumber: programming.turnNumber,
        phase: 'race-finished',
        robots,
        trace,
        optionDeck,
        nextOptionChoiceUid: null,
        pendingOptionDecision: null,
        nextReentryUid: null,
        winnerUids,
        runnersUpUids,
        summary: createRaceSummary(robots, winnerUids, runnersUpUids),
        playback,
        initialOptionDeck: cloneOptionDeck(
          initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
        )
      };
    }
  }

  resolveRepairCleanup(
    robots,
    trace,
    courseCells,
    optionDeck,
    setup.powerDownAllowed,
    course,
    setup.legacyOptionFlagAwards ? { ...scenarioRules, flag: { ...scenarioRules.flag, awardOptions: 0 } } : scenarioRules
  );

  for (const robot of robots.filter(({ isSuperbot, status }) => isSuperbot && status === 'active')) {
    const priorDamage = robot.damage;
    robot.damage = 0;
    robot.lockedRegisters = [];
    if (priorDamage) addTrace(trace, 6, robot.uid, null, 'repair', `${robot.name} discarded all damage as the SuperBot.`);
  }

  const resolution: ProgramResolution = {
    courseId: setup.courseId,
          ...(setup.legacyFactoryLayout ? { legacyFactoryLayout: true } : {}),
          ...(scenario && initialScenario ? { scenario: cloneScenario(scenario), initialScenario: cloneScenario(initialScenario) } : {}),
    turnNumber: programming.turnNumber,
    phase: 'turn-complete',
    robots,
    trace,
    optionDeck,
    nextOptionChoiceUid: null,
    pendingOptionDecision: null,
    nextReentryUid: null,
    winnerUids: [],
    runnersUpUids: [],
    summary: null,
    playback,
    initialOptionDeck: cloneOptionDeck(
      initialOptionDeck ?? createOptionDeck(`standalone-turn-${programming.turnNumber}`)
    )
  };
  updateResolutionPhase(resolution);
  const next = nextDestroyedRobot(robots);
  if (next) {
    addTrace(
      trace,
      6,
      next.uid,
      null,
      'reentry-required',
      `${next.name} must choose a legal re-entry cell and facing.`
    );
  }
  return resolution;
}
