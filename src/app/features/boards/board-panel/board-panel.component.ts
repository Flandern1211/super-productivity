import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList } from '@angular/cdk/drag-drop';
import { PlannerTaskComponent } from '../../planner/planner-task/planner-task.component';
import { DoneToggleComponent } from '../../../ui/done-toggle/done-toggle.component';
import {
  BoardPanelCfg,
  BoardPanelCfgScheduledState,
  BoardPanelCfgTaskDoneState,
  BoardPanelCfgTaskTypeFilter,
} from '../boards.model';
import {
  buildComparator,
  doesTaskMatchPanel,
  firstSpecificProjectId,
  isAllProjects,
  rewriteTagIdsForPanel,
} from '../boards.util';
import { select, Store } from '@ngrx/store';
import {
  selectAllTasksInActiveProjects,
  selectTaskById,
  selectTaskByIdWithSubTaskData,
} from '../../tasks/store/task.selectors';
import { toSignal } from '@angular/core/rxjs-interop';
import { AddTaskInlineComponent } from '../../planner/add-task-inline/add-task-inline.component';
import { T } from '../../../t.const';
import { TaskCopy } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { BoardsActions } from '../store/boards.actions';
import { moveItemInArray } from '../../../util/move-item-in-array';
import { unique } from '../../../util/unique';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { LocalDateStrPipe } from '../../../ui/pipes/local-date-str.pipe';
import { MatIcon } from '@angular/material/icon';
import { MatIconButton } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { DialogScheduleTaskComponent } from '../../planner/dialog-schedule-task/dialog-schedule-task.component';
import { MatDialog } from '@angular/material/dialog';
import { fastArrayCompare } from '../../../util/fast-array-compare';
import { first, take } from 'rxjs/operators';
import { dragDelayForTouch } from '../../../util/input-intent';
import { ShortPlannedAtPipe } from '../../../ui/pipes/short-planned-at.pipe';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { selectUnarchivedProjects } from '../../project/store/project.selectors';
import {
  moveProjectTaskToBacklogListAuto,
  moveProjectTaskToRegularListAuto,
} from '../../project/store/project.actions';
import { TaskAddEvent } from '../../tasks/add-task-bar/add-task-bar.component';

/** Drop-list payload for the subtask rows under a parent-only board card. */
export interface BoardSubtaskDropData {
  type: 'subtasks';
  parentId: string;
  panelId: string;
}

const isSubtaskDropData = (data: unknown): data is BoardSubtaskDropData =>
  !!data && typeof data === 'object' && (data as { type?: unknown }).type === 'subtasks';

@Component({
  selector: 'board-panel',
  standalone: true,
  imports: [
    CdkDrag,
    CdkDragHandle,
    DoneToggleComponent,
    PlannerTaskComponent,
    CdkDropList,
    AddTaskInlineComponent,
    LocalDateStrPipe,
    MatIcon,
    MatIconButton,
    TranslatePipe,
    ShortPlannedAtPipe,
    MsToStringPipe,
  ],
  templateUrl: './board-panel.component.html',
  styleUrl: './board-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BoardPanelComponent {
  T = T;
  dragDelayForTouch = dragDelayForTouch;

  panelCfg = input.required<BoardPanelCfg>();
  /** Sibling panels of the same board, used to label a subtask's current column. */
  otherPanels = input<BoardPanelCfg[]>([]);
  editBoard = output<void>();

  store = inject(Store);
  taskService = inject(TaskService);
  _matDialog = inject(MatDialog);

  allTasks$ = this.store.select(selectAllTasksInActiveProjects);
  allTasks = toSignal(this.allTasks$, {
    initialValue: [],
  });

  // Use selectUnarchivedProjects (not selectUnarchivedVisibleProjects) to include
  // hidden projects and INBOX, ensuring backlog filtering works for all tasks
  allProjects$ = this.store.select(selectUnarchivedProjects);
  allProjects = toSignal(this.allProjects$, {
    initialValue: [],
  });

  // Create a Set of all backlog task IDs for fast lookup
  allBacklogTaskIds = computed(() => {
    const backlogIds = new Set<string>();
    for (const project of this.allProjects()) {
      if (project && project.backlogTaskIds && Array.isArray(project.backlogTaskIds)) {
        project.backlogTaskIds.forEach((id) => backlogIds.add(id));
      }
    }
    return backlogIds;
  });

  totalEstimate = computed(() =>
    this.tasks().reduce((acc, task) => acc + (task.timeEstimate || 0), 0),
  );

  isManualOrder = computed(() => !this.panelCfg().sortBy);

  // Tags to auto-apply on a new task created via the inline-add row.
  // - AND mode (default): all required tags.
  // - OR mode: just the first required tag (one is enough).
  tagsToAddForInlineCreate = computed<string[]>(() => {
    const cfg = this.panelCfg();
    if (!cfg.includedTagIds?.length) return [];
    return cfg.includedTagsMatch === 'any' ? [cfg.includedTagIds[0]] : cfg.includedTagIds;
  });

  // Tags to strip from user input on a new task created via the inline-add row.
  // - OR mode (default): strip all excluded (any match disqualifies the task).
  // - AND mode: don't strip. add-task-bar applies this list blindly against the
  //   user's typed tags, so stripping "one excluded tag" would wrongly remove a
  //   single tag the user legitimately entered (task still wouldn't hit the
  //   AND-all exclusion). If the user somehow types every excluded tag, the
  //   new task simply won't appear in this panel on next filter pass.
  tagsToRemoveForInlineCreate = computed<string[]>(() => {
    const cfg = this.panelCfg();
    if (!cfg.excludedTagIds?.length) return [];
    return cfg.excludedTagsMatch === 'all' ? [] : cfg.excludedTagIds;
  });

  additionalTaskFields = computed(() => {
    const panelCfg = this.panelCfg();
    const tagsToAdd = this.tagsToAddForInlineCreate();
    const firstProjectId = isAllProjects(panelCfg.projectIds)
      ? undefined
      : firstSpecificProjectId(panelCfg.projectIds);

    return {
      ...(tagsToAdd.length ? { tagIds: tagsToAdd } : {}),
      ...(panelCfg.taskDoneState === BoardPanelCfgTaskDoneState.Done
        ? { isDone: true }
        : {}),
      ...(panelCfg.taskDoneState === BoardPanelCfgTaskDoneState.UnDone
        ? { isDone: false }
        : {}),
      ...(firstProjectId ? { projectId: firstProjectId } : {}),
      // TODO scheduledState
    };
  });

  tasks = computed(() => {
    const panelCfg = this.panelCfg();
    const orderedTasks: TaskCopy[] = [];
    const nonOrderedTasks: TaskCopy[] = [];

    // Hoist the backlog predicate out of the filter callback so it's allocated
    // once per recompute, not once per task.
    const isInBacklog = (t: Readonly<TaskCopy>): boolean => this._isTaskInBacklog(t);
    const allFilteredTasks = this.allTasks().filter((task) =>
      doesTaskMatchPanel(task, panelCfg, isInBacklog),
    );

    allFilteredTasks.forEach((task) => {
      const index = panelCfg.taskIds.indexOf(task.id);
      if (index > -1) {
        orderedTasks[index] = task;
      } else {
        nonOrderedTasks.push(task);
      }
    });
    const merged = [...orderedTasks, ...nonOrderedTasks].filter((t) => !!t);

    if (panelCfg.sortBy) {
      const dir = panelCfg.sortDir === 'desc' ? -1 : 1;
      const cmp = buildComparator(panelCfg.sortBy);
      merged.sort((a, b) => dir * cmp(a, b));
    }

    return merged;
  });

  readonly expandedParentIds = signal<ReadonlySet<string>>(new Set<string>());

  private readonly _allTasksById = computed(() => {
    const taskById = new Map<string, TaskCopy>();
    for (const task of this.allTasks()) {
      taskById.set(task.id, task);
    }
    return taskById;
  });

  readonly subTasksByParentId = computed(() => {
    const taskById = this._allTasksById();
    const subTasksByParentId = new Map<string, TaskCopy[]>();
    for (const parent of this.tasks()) {
      if (!parent.subTaskIds?.length) {
        continue;
      }
      const subTasks = parent.subTaskIds
        .map((id) => taskById.get(id))
        .filter((task): task is TaskCopy => !!task);
      subTasksByParentId.set(parent.id, subTasks);
    }
    return subTasksByParentId;
  });

  /**
   * A subtask list sits inside the column's own CdkDropList, which shadows the
   * board's CDK_DROP_LIST_GROUP provider (CdkDropList provides `undefined` for
   * it). Connect the list to the other columns explicitly so a subtask can
   * leave its parent and land in a sibling column.
   */
  readonly subtaskDropListIds = computed(() =>
    this.otherPanels()
      .filter((panel) => panel.id !== this.panelCfg().id)
      .map((panel) => `board-panel-drop-${panel.id}`),
  );

  async drop(ev: CdkDragDrop<BoardPanelCfg, string, TaskCopy>): Promise<void> {
    const panelCfg = ev.container.data;
    const task = ev.item.data;
    const previousData: unknown = ev.previousContainer.data;
    const isFromSubtaskList = isSubtaskDropData(previousData);

    // Subtasks are never reordered within a parent or transferred to another
    // parent; a subtask dropped back onto its own column is a no-op too.
    if (isFromSubtaskList && previousData.panelId === panelCfg.id) {
      return;
    }

    // A subtask can only land in a parent-only column if that column also shows
    // its parent; otherwise it would be tagged but never rendered.
    if (task.parentId && panelCfg.isParentTasksOnly) {
      const isParentShown = this.tasks().some((t) => t.id === task.parentId);
      if (!isParentShown) {
        return;
      }
    }

    // In sorted mode, intra-panel drops are no-ops: the task already matches the
    // panel filter and the visible order is derived from the comparator, not taskIds.
    if (
      !isFromSubtaskList &&
      ev.previousContainer.id === ev.container.id &&
      !this.isManualOrder()
    ) {
      return;
    }

    const prevTaskIds = this.tasks().map((t) => t.id);
    let taskIds: string[];
    if (isFromSubtaskList) {
      // The subtask is not a card in this column yet (it came from a nested
      // list), so insert it by drop position rather than previousIndex.
      taskIds = prevTaskIds.filter((id) => id !== task.id);
      taskIds.splice(ev.currentIndex, 0, task.id);
    } else if (prevTaskIds.includes(task.id)) {
      // move in array
      taskIds = moveItemInArray(prevTaskIds, ev.previousIndex, ev.currentIndex);
    } else {
      // NOTE: original array is mutated and splice does not return a new array
      taskIds = prevTaskIds.splice(ev.currentIndex, 0, task.id) && prevTaskIds;
    }

    const newTagIds = rewriteTagIdsForPanel(task.tagIds || [], panelCfg);

    const updates: Partial<TaskCopy> = {};

    // conditional updates
    if (!fastArrayCompare(task.tagIds || [], newTagIds)) {
      this.taskService.updateTags(task, unique(newTagIds));
    }
    if (panelCfg.taskDoneState === BoardPanelCfgTaskDoneState.Done && !task.isDone) {
      updates.isDone = true;
    } else if (
      panelCfg.taskDoneState === BoardPanelCfgTaskDoneState.UnDone &&
      task.isDone
    ) {
      updates.isDone = false;
    }

    const firstProjectId = firstSpecificProjectId(panelCfg.projectIds);
    if (
      firstProjectId &&
      panelCfg.projectIds &&
      panelCfg.projectIds.length > 0 &&
      !isAllProjects(panelCfg.projectIds) &&
      !panelCfg.projectIds.includes(task.projectId)
    ) {
      const taskWithSubTasks = await this.store
        .pipe(
          select(selectTaskByIdWithSubTaskData, { id: task.parentId || task.id }),
          take(1),
        )
        .toPromise();

      this.store.dispatch(
        TaskSharedActions.moveToOtherProject({
          task: taskWithSubTasks,
          targetProjectId: firstProjectId,
        }),
      );
    }

    if (Object.keys(updates).length > 0) {
      this.store.dispatch(
        TaskSharedActions.updateTask({ task: { id: task.id, changes: updates } }),
      );
    }

    this.store.dispatch(
      BoardsActions.updatePanelCfgTaskIds({
        panelId: panelCfg.id,
        taskIds,
      }),
    );

    this._checkToScheduledTask(panelCfg, task.id);
    this._checkBacklogState(panelCfg, task.id);
  }

  async afterTaskAdd({ taskId, isAddToBottom, isNewTask }: TaskAddEvent): Promise<void> {
    const panelCfg = this.panelCfg();

    if (!isNewTask) {
      const task = await this.store
        .select(selectTaskById, { id: taskId })
        .pipe(first())
        .toPromise();
      if (!task) {
        return;
      }

      const newTagIds = unique(rewriteTagIdsForPanel(task.tagIds || [], panelCfg));

      if (!fastArrayCompare(task.tagIds || [], newTagIds)) {
        this.taskService.updateTags(task, newTagIds);
      }
      return;
    }

    this.store.dispatch(
      BoardsActions.updatePanelCfgTaskIds({
        panelId: panelCfg.id,
        taskIds: isAddToBottom
          ? [...panelCfg.taskIds, taskId]
          : [taskId, ...panelCfg.taskIds],
      }),
    );

    this._checkToScheduledTask(panelCfg, taskId);
    this._checkBacklogState(panelCfg, taskId);
  }

  scheduleTask(task: TaskCopy, ev?: MouseEvent): void {
    ev?.preventDefault();
    ev?.stopPropagation();
    this._matDialog.open(DialogScheduleTaskComponent, {
      restoreFocus: true,
      data: { task },
    });
  }

  subTasksFor(task: TaskCopy): TaskCopy[] {
    return this.subTasksByParentId().get(task.id) || [];
  }

  isSubtaskExpanded(parentId: string): boolean {
    return this.expandedParentIds().has(parentId);
  }

  toggleSubtaskExpansion(parentId: string): void {
    const next = new Set(this.expandedParentIds());
    if (next.has(parentId)) {
      next.delete(parentId);
    } else {
      next.add(parentId);
    }
    this.expandedParentIds.set(next);
  }

  openSubtask(task: TaskCopy, event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.taskService.setSelectedId(task.id);
  }

  toggleSubtaskDone(task: TaskCopy): void {
    this.taskService.toggleDoneWithAnimation(task.id, task.isDone, () => {});
  }

  /**
   * A subtask can carry another (non parent-only) column's tag while it stays
   * nested under its parent. Label the row with that column's title so the
   * expanded list shows where the subtask went.
   */
  subtaskColumnTitle(task: TaskCopy): string | null {
    const currentPanelId = this.panelCfg().id;
    const isInBacklog = (t: Readonly<TaskCopy>): boolean => this._isTaskInBacklog(t);
    for (const panel of this.otherPanels()) {
      if (panel.id === currentPanelId) {
        continue;
      }
      if (panel.isParentTasksOnly) {
        continue;
      }
      // Only positive (tag-based) columns get a marker; "to do" is the absence
      // of another column's tag.
      if (!panel.includedTagIds?.length) {
        continue;
      }
      if (doesTaskMatchPanel(task, panel, isInBacklog)) {
        return panel.title;
      }
    }
    return null;
  }

  onSubtaskListDrop(_event: CdkDragDrop<unknown, string, TaskCopy>): void {
    // Subtask rows are never reordered or moved between parents from the board.
    // Cross-column drops are handled by the target panel's drop().
  }

  readonly rejectSubtaskListDrop = (): boolean => false;

  private async _checkToScheduledTask(
    panelCfg: BoardPanelCfg,
    taskId: string,
  ): Promise<void> {
    if (panelCfg.scheduledState === BoardPanelCfgScheduledState.Scheduled) {
      const task = await this.store
        .select(selectTaskById, { id: taskId })
        .pipe(first())
        .toPromise();
      if (!task.dueDay && !task.dueWithTime) {
        this.scheduleTask(task);
      }
    }
    if (panelCfg.scheduledState === BoardPanelCfgScheduledState.NotScheduled) {
      this.store.dispatch(
        TaskSharedActions.unscheduleTask({
          id: taskId,
          isSkipToast: false,
        }),
      );
    }
  }

  private async _checkBacklogState(
    panelCfg: BoardPanelCfg,
    taskId: string,
  ): Promise<void> {
    if (
      !panelCfg.backlogState ||
      panelCfg.backlogState === BoardPanelCfgTaskTypeFilter.All
    ) {
      return;
    }

    const task = await this.store
      .select(selectTaskById, { id: taskId })
      .pipe(first())
      .toPromise();

    if (!task || !task.projectId) {
      return;
    }

    const project = this.allProjects().find((p) => p.id === task.projectId);
    const isInBacklog = this._isTaskInBacklog(task);

    if (panelCfg.backlogState === BoardPanelCfgTaskTypeFilter.NoBacklog && isInBacklog) {
      this.store.dispatch(
        moveProjectTaskToRegularListAuto({
          taskId: task.id,
          projectId: task.projectId,
          isMoveToTop: false,
        }),
      );
    } else if (
      panelCfg.backlogState === BoardPanelCfgTaskTypeFilter.OnlyBacklog &&
      !isInBacklog &&
      project?.isEnableBacklog
    ) {
      this.store.dispatch(
        moveProjectTaskToBacklogListAuto({
          taskId: task.id,
          projectId: task.projectId,
        }),
      );
    }
  }

  _isTaskInBacklog(task: Readonly<TaskCopy>): boolean {
    return this.allBacklogTaskIds().has(task.parentId || task.id);
  }
}
