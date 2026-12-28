# Connect your Amazon account

Payout Planner uses your own private Amazon app. Only you can reach your data, and the planner only reads: it never changes anything in your Amazon account.

You must be the **primary user** of the seller account.

1. **Register as a private developer.** In Seller Central, open **Apps and Services > Develop Apps** and fill in the developer profile for your own business. Ask for the **Finance and Accounting** role. No other role is needed. Amazon reviews the request, so this step can take a while.
2. **Create an app.** Once approved, add a new app client with API type **SP API** and select the **Finance and Accounting** role.
3. **Copy the client ID and secret.** Open **LWA credentials** on the app. They go in `SPAPI_CLIENT_ID` and `SPAPI_CLIENT_SECRET`.
4. **Authorize the app.** Choose **Authorize app** for your account and copy the refresh token. It goes in the variable for your region:

   | Variable | Region |
   | --- | --- |
   | `SPAPI_REFRESH_TOKEN_NA` | North America and Brazil |
   | `SPAPI_REFRESH_TOKEN_EU` | Europe, UK, Turkey, Middle East, India and South Africa |
   | `SPAPI_REFRESH_TOKEN_FE` | Japan, Australia and Singapore |

5. **Restart the planner.** The first sync starts by itself. Amazon allows one request every two seconds, so a busy account can take several minutes.

Amazon's own guide: [Authorize private applications](https://developer-docs.amazon/sp-api/docs/self-authorization.md).

## If the sync fails

- **"Amazon sign-in failed"**: the client ID, secret or refresh token is wrong, or the secret has expired and needs to be rotated.
- **"Amazon answered 403"**: the app does not have the Finance and Accounting role, or you added the role after authorizing. Authorize the app again and use the new refresh token.
