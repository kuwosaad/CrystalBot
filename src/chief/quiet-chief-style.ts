import { protectedRows, protectedContent } from "../chat/tool-visibility";

export const QUIET_STYLE_ID = "liquid-ui-quiet-chief-css";

/** A page opened on a search hit or link shows every row, since the target may be a step. */
const ROW = '[data-chief-quiet]:not([data-chief-target]) [data-timeline-row-list="top-level"] [data-timeline-row-id]';
/** bb draws a lone read, listing, skill, search, thought or compaction as a flat row, so only its icon tells it apart. */
const FLAT_STEP = ':has([data-icon="FileText"], [data-icon="Folder"], [data-icon="Zap"], [data-icon="Search"], [data-icon="Globe"], [data-icon="AiBrain01"], [data-icon="CircleArrowShrink"]), ' +
  '[data-timeline-row-id*=":command:"]:has([data-icon="Terminal"])';

// If the Running overlay fails to mount, keep native steps and work controls.
const WITH_RUNNING = "body:has([data-running-widget-root])";

export const QUIET_CSS = `
/* Disclosures include helper replies and native batch notices. Keep their
   message IDs even before the metadata plugin has mounted. */
${WITH_RUNNING} ${ROW}:not(:is(${protectedRows})):is(:has(> div > [class~="group/timeline-row"]), ${FLAT_STEP}):not(:has(${protectedContent})) { display:none }
/* The Running widget already lists running bots, so a card only needs its name and task. */
${WITH_RUNNING} [data-chief-quiet] [data-result-card] [data-card-extra] { display:none }
${WITH_RUNNING} [data-chief-quiet] [data-result-card="working"] :is([data-card-line],[data-card-actions]) { display:none }
/* These repeat the Running widget, whether or not steps are shown. */
${WITH_RUNNING} [data-chief-classic] [data-app-composer] :is(section:has(> #thread-prompt-banner-child-threads-toggle), [data-parent-board-root]) { display:none }
`;
