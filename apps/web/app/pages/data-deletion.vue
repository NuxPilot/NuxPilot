<script setup lang="ts">
// Public: the "data deletion instructions" address Meta asks for before an app can be published.
definePageMeta({ layout: "public", title: "Data deletion" });
</script>

<template>
  <article>
    <h1>How to delete your data</h1>
    <p>
      This is a private copy of NuxPilot, a personal AI assistant that one person runs for their own use. On this page, “the
      owner” means that person. The <NuxtLink to="/privacy">privacy policy</NuxtLink> explains what's stored.
    </p>

    <h2>If you're not the owner</h2>
    <ol>
      <li>Ask the owner to delete your data. Contact them the way you normally would, or through the Facebook Page or phone number you messaged.</li>
      <li>Tell them which app you used (for example Messenger or WhatsApp) and the name on your account, so they can find your data.</li>
      <li>The assistant can't delete data by itself when you message it. The owner has to do it.</li>
    </ol>
    <p>
      If you were only told that the assistant is private, it stored your user ID, display name, conversation ID and a linking
      code. The code expires after one hour. After that, the record is deleted the next time someone who isn't linked messages the
      assistant.
    </p>

    <h2>If you're the owner</h2>
    <p>Sign in to NuxPilot, then:</p>
    <ul>
      <li><strong>Linked account:</strong> Settings → Channels → Linked accounts → Unlink.</li>
      <li><strong>Channel and its tokens:</strong> Settings → Channels → Disconnect.</li>
      <li><strong>Messages:</strong> open the chat's menu and choose Delete or Clear chat.</li>
      <li><strong>Files:</strong> open Files and press the bin button.</li>
      <li><strong>Remembered details:</strong> Settings → Personalise → Memory. Earlier versions stay under Learned → Memory changes.</li>
      <li><strong>Everything:</strong> delete the nuxpilot Workers, database and storage bucket in the Cloudflare dashboard.</li>
    </ul>

    <h2>Copies held by other services</h2>
    <p>
      Deleting data here doesn't remove copies held by the messaging app or the AI model provider. To remove this app from your
      Facebook account, open Facebook and go to Settings → Apps and websites.
    </p>
  </article>
</template>
