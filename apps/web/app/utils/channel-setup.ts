export const channelIcon = (id: string): string => PLATFORM_ICON[id] ?? "i-lucide-message-square";

const PLATFORM_ICON: Record<string, string> = {
  telegram: "i-lucide-send",
  whatsapp: "i-lucide-phone",
  messenger: "i-lucide-message-circle",
  x: "i-lucide-at-sign",
  slack: "i-lucide-hash",
  discord: "i-lucide-gamepad-2",
  email: "i-lucide-mail",
};

/**
 * Channels not offered for now; one that is already connected still shows, so it can be disconnected.
 * X: its DMs move to encrypted chats from January 2027, which our adapter can't read, and the
 * Account Activity API we receive them through closes on 31 March 2027. Empty this to bring it back.
 */
export const HIDDEN_CHANNELS: ReadonlySet<string> = new Set(["x"]);
export const channelShown = (c: { id: string; configured: boolean }) => c.configured || !HIDDEN_CHANNELS.has(c.id);

export interface Field { key: string; label: string; secret?: boolean; optional?: boolean; help?: string }
export interface PlatformSetup { fields: Field[]; steps: string[]; warning?: string }

/** What each platform needs, and where the owner finds it. */
export const channelSetup = (assistant: string): Record<string, PlatformSetup> => ({
  slack: {
    fields: [
      { key: "botToken", label: "Bot User OAuth Token", secret: true, help: "OAuth & Permissions → Bot User OAuth Token. Starts with xoxb-." },
      { key: "signingSecret", label: "Signing secret", secret: true, help: "Basic Information → App Credentials → Signing Secret (press Show)." },
    ],
    steps: [
      "Press Copy app manifest below. It already has this app's address in it.",
      "Go to api.slack.com/apps and choose Create New App → From a manifest. Pick your workspace, paste the manifest, and create the app.",
      "Slack may warn that the Request URL isn't verified yet. That's expected: NuxPilot can only answer once it has the secrets.",
      "Open Install App and press Install to Workspace, then Allow.",
      "Copy the Bot User OAuth Token and the Signing Secret into the fields below, and connect.",
      "Back in Slack, open Event Subscriptions. If the Request URL shows a warning, press Retry: it should now say Verified.",
      `In Slack, find ${assistant} under Apps in the sidebar and send it a message. It replies with a 6-digit code: type it under Link your account at the top of this page.`,
    ],
  },
  discord: {
    fields: [{ key: "botToken", label: "Bot token", secret: true, help: "Developer Portal → your app → Bot → Reset Token. This is the only value you need from Discord." }],
    steps: [
      `Go to discord.com/developers/applications and press New Application. Name it ${assistant}.`,
      "Open Bot in the left menu, press Reset Token and copy the token. No intents need turning on. You can ignore the Application ID, Public Key and Client Secret, and leave Interactions Endpoint URL alone: NuxPilot handles those.",
      "Paste the token below and connect. NuxPilot adds the /ask command and points Discord at this app for you.",
      `After connecting, press Add ${assistant} to a server on this card. A private server just for you is fine.`,
      `In Discord, open that server, click ${assistant} in the member list and send it a message from there. If Discord won't let you, right-click the server icon, open Privacy Settings and allow direct messages.`,
      `In that DM, type /ask hello and pick the /ask command from the menu that pops up. ${assistant} replies with a 6-digit code: type it under Link your account at the top of this page. After that you can also just message it normally.`,
    ],
  },
  whatsapp: {
    fields: [
      { key: "accessToken", label: "Access token", secret: true, help: "The System User token from Business settings. The temporary token on the API Setup page stops working within hours." },
      { key: "phoneNumberId", label: "Phone number ID", help: "On API Setup: the ID that goes with the From number, not the phone number itself." },
      { key: "appSecret", label: "App secret", secret: true, help: "App settings → Basic → App secret → Show. Used to check that messages really come from Meta." },
      { key: "wabaId", label: "WhatsApp Business Account ID", optional: true, help: "In Business settings → WhatsApp accounts → your number → Messaging accounts tab. With it, NuxPilot sets the webhook for you." },
    ],
    steps: [
      "You need a Facebook account registered at developers.facebook.com, and a business portfolio. That's just a free folder for your app: you don't need a registered company. If you don't have one, go to business.facebook.com, press Create a business portfolio (it may be in the drop-down at the top left), give it a name without special characters, and confirm the email Meta sends you.",
      "At developers.facebook.com/apps press Create App. Enter a name and your email, choose the use case Connect with customers through WhatsApp, then pick your business portfolio. If it says No businesses available, create the portfolio first (step 1) and reload the page. You can leave verifying the business for later.",
      "On the page that opens, press Start using the API to reach API Setup. If no account is connected yet, press Create a WhatsApp Business account. Choose Meta's test number under From, and add your own mobile number under To.",
      "Copy the Phone number ID from API Setup and the App secret from App settings → Basic. The WhatsApp Business Account ID is at business.facebook.com/settings: open WhatsApp accounts, click your number, then the Messaging accounts tab.",
      "Go to business.facebook.com/settings, open System users and add one with the Admin role. Press Assign assets and give it full control of your app and your WhatsApp account. Reload the page before the next step, or Meta may say the user has no role on the app.",
      "Press Generate token for that user and choose your app. For expiration pick Never if it's offered; otherwise pick 60 days, and paste a new token here before it runs out. Tick whatsapp_business_messaging, whatsapp_business_management and, if listed, business_management.",
      "Fill in the fields below and connect. With the account ID filled in, NuxPilot sets the webhook and switches on messages for you.",
      "Message the number from your phone. It replies with a 6-digit code: type it under Link your account at the top of this page.",
      "Only if connecting said the webhook wasn't set: in your Meta app open Use cases → Customize → Configuration, paste the Callback URL and Verify token from this card, save, then subscribe to the messages field.",
      "No reply? Check your own number is in the To list on API Setup. Meta may also hold back real messages until the app is published. Copy the Privacy policy and Data deletion addresses from this card into App settings → Basic and save, then press Publish in the app's left menu.",
    ],
    warning: `Meta's WhatsApp terms restrict general-purpose AI assistants in many countries, and Meta decides who that covers, so it could block the number. Use the test number rather than one you rely on. WhatsApp also only lets ${assistant} message you within 24 hours of your last message: outside that, messages ${assistant} starts go to another linked app or stay in the web app.`,
  },
  messenger: {
    fields: [
      { key: "pageAccessToken", label: "Page access token", secret: true, help: `From Generate access tokens in the Messenger use case, for the Page ${assistant} answers as.` },
      { key: "appSecret", label: "App secret", secret: true, help: "App settings → Basic → App secret → Show." },
      { key: "appId", label: "App ID", optional: true, help: "App settings → Basic. Usually found from the token; fill it in if connecting says it couldn't find it." },
    ],
    steps: [
      `You need a Facebook Page for ${assistant} to answer as. Create one at facebook.com/pages/create; any category works.`,
      "At developers.facebook.com/apps press Create App and choose the use case Engage with customers on Messenger from Meta. If you made an app for WhatsApp, you can try adding this use case to it instead. If Meta asks for a business portfolio and you have none, create a free one at business.facebook.com first: you don't need a registered company.",
      "In the app, open Use cases, press Customize on the Messenger one, and open its Messenger API settings. Under Generate access tokens press Connect, choose your Page and allow what it asks. Then generate the Page's token and copy it.",
      "Fill in the fields below and connect. NuxPilot sets the webhook and subscribes your Page for you.",
      "Message the Page from your own Facebook account. It replies with a 6-digit code: type it under Link your account at the top of this page.",
      "If connecting said one step is left: in the same Messenger API settings press Add Subscriptions next to your Page and tick messages.",
      "Only if connecting said the webhook wasn't set: under Configure webhooks there, paste the Callback URL and Verify token from this card and save. Then press Add Subscriptions next to your Page and tick messages.",
      "No reply? Meta may hold back real messages until the app is published. Copy the Privacy policy and Data deletion addresses from this card into App settings → Basic, add an app icon (512 to 1024 pixels square) and save, then press Publish in the app's left menu. You don't need App Review: without it, only people with a role on the app (you) can use it.",
    ],
    warning: `Messenger also has a 24-hour window for messages ${assistant} starts.`,
  },
  x: {
    fields: [
      { key: "consumerSecret", label: "API key secret", secret: true, help: "Keys and tokens → Consumer keys. Signs and verifies webhooks." },
      { key: "userAccessToken", label: "User access token (OAuth 2.0)", secret: true, optional: true, help: `For the X account ${assistant} answers as, with dm.read, dm.write, tweet.read and users.read.` },
      { key: "clientId", label: "Client ID", optional: true, help: "Instead of a fixed token: OAuth 2.0 client ID plus a refresh token (offline.access), refreshed automatically." },
      { key: "clientSecret", label: "Client secret", secret: true, optional: true },
      { key: "refreshToken", label: "Refresh token", secret: true, optional: true },
      { key: "bearerToken", label: "App bearer token", secret: true, optional: true, help: "Keys and tokens → Bearer Token. Only used once, to register the webhook; it isn't saved." },
    ],
    steps: [
      "At console.x.com, create an app with OAuth 2.0 user authentication and the DM scopes, and buy some credits.",
      "Fill in the fields below and connect. With the app bearer token and a user access token, NuxPilot registers the webhook and subscribes the account for you.",
      `Only if it wasn't done for you: this card shows a Callback URL. Register it with the Account Activity API (POST /2/webhooks), then subscribe ${assistant}'s account to it (POST /2/account_activity/webhooks/<id>/subscriptions/all). NuxPilot answers X's CRC check by itself, and this card shows when X has verified the URL.`,
      `DM ${assistant}'s account from yours. It replies with a 6-digit code: type it under Link your account at the top of this page.`,
    ],
    warning: "Not recommended at the moment. From 1 January 2027 X moves direct messages to encrypted chats, which NuxPilot can't read yet, so messages may never arrive. X is also closing the service NuxPilot uses to receive messages on 31 March 2027. The X API is pay-per-use, so you would be paying for something that may not work.",
  },
});
