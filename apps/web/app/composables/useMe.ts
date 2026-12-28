import { DEFAULT_ASSISTANT_NAME } from "@nuxpilot/shared";

export interface Me {
  setupComplete: boolean;
  setupNeedsToken: boolean;
  user: { id: string; name: string; email: string } | null;
  /** The owner's name for their assistant; null when nobody is signed in. */
  assistantName: string | null;
}

/** The product name, shown before sign-in and in places that are about the software itself. */
export const PRODUCT_NAME = "NuxPilot";

/** Bootstrap state shared across the app; refresh after sign-in/out or a rename. */
export function useMe() {
  const me = useState<Me | null>("me", () => null);
  async function refresh() {
    me.value = await useRequestFetch()<Me>("/api/me");
    return me.value;
  }
  return { me, refresh };
}

/** What the owner calls their assistant ("Pilot" unless renamed). */
export function useAssistantName() {
  const { me } = useMe();
  return computed(() => me.value?.assistantName || DEFAULT_ASSISTANT_NAME);
}
