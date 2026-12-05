---
title: "Move from SecureCRT"
description: "Import SecureCRT SSH2 sessions from an XML export, an INI file or a Sessions folder."
---

In SecureCRT use [Tools → Export Settings](https://www.vandyke.com/products/securecrt/faq/) to export sessions to XML. In Elti select **Hosts → Import Hosts… → SecureCRT** and choose the XML. You can instead choose an individual session `.ini` file or the entire **Sessions folder**.

Elti reads SSH2 endpoints, folder paths, key references and dependent sessions used as jump hosts. Select both the target and its jump host if neither is already in your vault. Separate personal data, encrypted credentials, button-bar macros and firewall definitions stay in SecureCRT.

[Reviewing and importing hosts](/docs/hosts/#import-hosts)
