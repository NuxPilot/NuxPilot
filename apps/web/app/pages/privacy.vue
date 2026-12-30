<script setup lang="ts">
// Public: Meta asks for this address before it lets a WhatsApp or Messenger app be published.
// Keep it in step with docs/user/20-privacy-and-your-data.md.
definePageMeta({ layout: "public", title: "Privacy policy" });
</script>

<template>
  <article>
    <h1>Privacy policy</h1>
    <p>Last updated: 29 December 2026</p>
    <p>
      This is a private copy of NuxPilot, a personal AI assistant. One person runs it, for their own use, on their own
      Cloudflare account. On this page, “the owner” means that person. The makers of NuxPilot don't receive any messages or
      personal data from it.
    </p>

    <h2>If you message the assistant and you're not the owner</h2>
    <p>The assistant is private, so it only replies that it's private and gives you a linking code. When that happens:</p>
    <ul>
      <li>It stores your user ID and display name on that app, the ID of the conversation, and the code. The code expires after one hour. After that, the record is deleted the next time someone who isn't linked messages the assistant.</li>
      <li>Your message isn't sent to an AI model or added to any chat. A technical copy may be kept so that the reply can be delivered.</li>
      <li>If the owner enters the code, your account is linked and the next section applies to you.</li>
    </ul>

    <h2>If your account is linked</h2>
    <p>The assistant stores:</p>
    <ul>
      <li>your user ID and display name on that app, and when you last wrote;</li>
      <li>the messages, pictures, voice notes and files you send, and its replies;</li>
      <li>things it remembers from those conversations, and tasks or reminders you ask for.</li>
    </ul>
    <p>This is used only to answer you and carry out what you ask. It isn't sold or used for advertising.</p>

    <h2>Who else handles the data</h2>
    <ul>
      <li><strong>Cloudflare</strong> hosts the assistant and stores its data.</li>
      <li><strong>The AI model provider the owner chose</strong> receives the messages, files and remembered details needed to write each reply. This could be Cloudflare, DeepSeek, Anthropic, OpenAI, Google, another provider, or a model on the owner's own computer. With OpenAI, it may go through the owner's own ChatGPT account.</li>
      <li><strong>The messaging app you use</strong>, such as WhatsApp or Messenger from Meta, carries the messages.</li>
      <li><strong>Other services the owner has turned on</strong>, such as connected tools, receive what's needed for a request that uses them.</li>
      <li><strong>Web search</strong> sends the search words to the service that answers: Wikipedia, Global Voices, Hacker News (run by Algolia) and MET Norway; Firecrawl, only if the owner has connected their account; or Cloudflare and its search provider, only if the owner has bought credits.</li>
    </ul>
    <p>Each of these has its own privacy policy, and may handle data in other countries.</p>

    <h2>How long it's kept</h2>
    <p>
      Conversations, files and remembered details are kept until the owner deletes them. Error and request logs are kept for a
      limited time set by Cloudflare. Bot tokens, API keys and sign-ins to other services are encrypted before they're stored.
    </p>

    <h2>Your choices</h2>
    <p>
      You can ask the owner for a copy of your data, or to correct or delete it. Contact them the way you normally would, or
      through the Facebook Page or phone number you messaged. The <NuxtLink to="/data-deletion">data deletion page</NuxtLink>
      has the steps.
    </p>
  </article>
</template>
