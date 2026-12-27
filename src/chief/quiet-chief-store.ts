import { createExternalStore, storageGet, storageSet } from "../interface/ui-shared";

// One preference for every chat. Leave the two old button choices untouched
// for rollback, but only a new /show-tools opts in now that buttons are gone.
export const STEPS_PREFERENCE = "liquid-ui:chat-steps:v2";
const steps = createExternalStore<boolean>(storageGet(STEPS_PREFERENCE) === "on");
export const useChiefSteps = () => steps.use();
export const subscribeChiefSteps = steps.subscribe;
export function setChiefSteps(on: boolean) {
  storageSet(STEPS_PREFERENCE, on ? "on" : "off");
  steps.set(on);
}

// Another tab changed the choice. A cleared storage (key null) means quiet.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === STEPS_PREFERENCE || event.key === null) steps.set(event.newValue === "on");
  });
}
