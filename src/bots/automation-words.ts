import type { AutomationTrigger, BotAutomation } from "./bot-automations-contract";

/** Pinned in every new bot chat, so "do this every morning" is something any bot can set up by itself. */
export const AUTOMATION_BRIEFING = "When the user wants something done on a schedule, set it up yourself with the `automations` skill. Pass `--target-thread \"$BB_THREAD_ID\"` so every run comes back to this chat, and update a matching automation instead of adding a second. Then say in one line what will run and when. It shows under Automations in your Bot settings.";

/** Schedules in the words a person would use. */

const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** More times than this in one line stop being readable. */
const MOST_TIMES = 8;
const listed = (words: readonly string[]) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
const clock = (hour: number, minute: number) => new Date(2000, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const inARow = (values: readonly number[]) => values.length > 2 && values.every((value, index) => value === values[0]! + index);
/** "1 to 7" for a run of values, "1 and 15" otherwise. */
const spanned = (values: readonly number[], word: (value: number) => string) =>
  inARow(values) ? `${word(values[0]!)} to ${word(values.at(-1)!)}` : listed(values.map(word));

/** Every value a cron field stands for, or null for anything beyond lists, ranges, steps and names. */
function expand(field: string, min: number, max: number, names: readonly string[] = []): number[] | null {
  const values = new Set<number>();
  const value = (text: string) => {
    const named = names.findIndex((name) => name.slice(0, 3).toLowerCase() === text.toLowerCase());
    const found = named >= 0 ? named + min : /^\d{1,2}$/.test(text) ? Number(text) : NaN;
    return found >= min && found <= max ? found : null;
  };
  for (const part of field.split(",")) {
    const [, start = "", end, every] = /^(\*|\w+)(?:-(\w+))?(?:\/(\d{1,2}))?$/.exec(part) ?? [];
    const from = start === "*" ? min : value(start);
    const to = start === "*" || (every && !end) ? max : value(end ?? start);
    const step = every ? Number(every) : 1;
    if (from === null || to === null || from > to || step < 1 || step > max - min + 1 || (start === "*" && end)) return null;
    for (let at = from; at <= to; at += step) values.add(at);
  }
  return [...values].sort((a, b) => a - b);
}

function dayWords(date: string, month: string, weekday: string): string | null {
  // Cron runs on either when both are set, which no short phrase says well.
  if (date !== "*" && weekday !== "*") return null;
  const months = expand(month, 1, 12, MONTHS);
  const dates = expand(date, 1, 31);
  const week = expand(weekday, 0, 7, DAYS);
  if (!months || !dates || !week) return null;
  const inMonths = months.length < 12 ? spanned(months, (value) => MONTHS[value - 1]!) : null;
  if (dates.length < 31) {
    return dates.length > MOST_TIMES && !inARow(dates) ? null
      : `${dates.length > 1 ? "Days" : "Day"} ${spanned(dates, String)} of ${inMonths ?? "each month"}`;
  }
  const weekdays = [...new Set(week.map((day) => day % 7))].sort((a, b) => a - b);
  const on = weekdays.length === 7 ? "Every day" : weekdays.join() === "1,2,3,4,5" ? "Weekdays" : weekdays.join() === "0,6" ? "Weekends"
    : spanned(weekdays, (day) => DAYS[day]!);
  return inMonths ? `${on} in ${inMonths}` : on;
}

/** `often` reads on its own ("every 30 minutes"); otherwise it needs the days in front ("at 9:00 AM"). */
function clockWords(minute: string, hour: string): { text: string; often: boolean } | null {
  const minutes = expand(minute, 0, 59);
  const hours = expand(hour, 0, 23);
  if (!minutes || !hours) return null;
  // A step starts over each hour or day, so only one that divides it is really "every N".
  const every = (values: readonly number[], size: number) => {
    const step = size / values.length;
    return values.length > 1 && values.every((value, index) => value === index * step) ? step : null;
  };
  const minuteStep = every(minutes, 60);
  const hourly = minuteStep === 1 ? "every minute" : minuteStep ? `every ${minuteStep} minutes`
    : minutes.length === 1 ? "every hour" : minutes.length <= MOST_TIMES ? `every hour at ${listed(minutes.map(String))} past` : null;
  if (hours.length === 24) {
    return hourly ? { text: minutes.length === 1 && minutes[0] ? `every hour at ${minutes[0]} past` : hourly, often: true } : null;
  }
  const hourStep = every(hours, 24);
  if (hourStep && hours.length > 2 && minutes.length === 1 && minutes[0] === 0) return { text: `every ${hourStep} hours`, often: true };
  const span = `from ${clock(hours[0]!, minutes[0]!)} to ${clock(hours.at(-1)!, minutes.at(-1)!)}`;
  if (inARow(hours)) return hourly ? { text: `${hourly} ${span}`, often: false } : null;
  if (hours.length * minutes.length <= MOST_TIMES) {
    return { text: `at ${listed(hours.flatMap((at) => minutes.map((past) => clock(at, past))))}`, often: false };
  }
  return hours.length === 1 && hourly ? { text: `${hourly} ${span}`, often: false } : null;
}

function cronWords(cron: string): string | null {
  const [minute = "", hour = "", date = "", month = "", weekday = "", ...rest] = cron.trim().split(/\s+/);
  if (rest.length) return null;
  const on = dayWords(date, month, weekday);
  const when = clockWords(minute, hour);
  if (!on || !when) return null;
  if (when.often && on === "Every day") return when.text[0]!.toUpperCase() + when.text.slice(1);
  return when.text.startsWith("at ") ? `${on} ${when.text}` : `${on}, ${when.text}`;
}

/** Whether the words say when it runs. If not, show its next times instead. */
export const hasScheduleWords = (trigger: AutomationTrigger) => trigger.triggerType === "once" || cronWords(trigger.cron) !== null;

/** "Weekdays at 9:00 AM". Names the time zone only when it isn't this device's. */
export function scheduleWords(trigger: AutomationTrigger, here = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  if (trigger.triggerType === "once") return "Once";
  const words = cronWords(trigger.cron) ?? "Custom schedule";
  // Zones have aliases (Asia/Calcutta is Asia/Kolkata), so compare what they mean rather than their names.
  // "Every 30 minutes" is the same everywhere; anything naming a day or a time isn't.
  return !/^Every (minute|hour|\d+ (minutes|hours))$/.test(words) && canonical(trigger.timezone) !== canonical(here) ? `${words} (${trigger.timezone.replaceAll("_", " ")})` : words;
}

function canonical(timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone.replace("Asia/Calcutta", "Asia/Kolkata");
  } catch {
    return timeZone;
  }
}

/** "today at 1:00 PM", "tomorrow at 9:00 AM", "Dec 30 at 9:00 AM". */
export function timeWords(at: number, now: number): string {
  const date = new Date(at);
  const midnight = (value: number) => new Date(value).setHours(0, 0, 0, 0);
  const apart = Math.round((midnight(at) - midnight(now)) / 86_400_000);
  const day = apart === 0 ? "today" : apart === 1 ? "tomorrow" : apart === -1 ? "yesterday" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${day} at ${clock(date.getHours(), date.getMinutes())}`;
}

/** "Next runs: tomorrow at 9:00 AM, Jan 4 at 9:00 AM and Feb 1 at 9:00 AM". */
export const upcomingWords = (item: BotAutomation, now: number) =>
  `${item.on ? "Next runs" : "When on, it would run"}: ${listed(item.upcoming.map((at) => timeWords(at, now)))}`;

/** The one thing worth knowing about it right now. */
export function statusWords(item: BotAutomation, now: number): { text: string; failed: boolean } {
  if (item.lastStatus === "running") return { text: "Running now", failed: false };
  // "Once" doesn't say when, so a one-time reminder that didn't run as planned keeps its date here.
  const setFor = item.trigger.triggerType === "once" ? `, set for ${timeWords(item.trigger.runAt, now)}` : "";
  if (item.lastStatus === "failed") return { text: (item.on ? "Last run failed" : "Off after a failed run") + setFor, failed: true };
  if (item.finished) return { text: item.lastRunAt ? `Ran ${timeWords(item.lastRunAt, now)}` : `Missed while off${setFor}`, failed: false };
  if (!item.on) return { text: `Off${setFor}`, failed: false };
  return { text: item.nextRunAt ? `Next: ${timeWords(item.nextRunAt, now)}` : "Not scheduled", failed: false };
}
