const overview = `umb - work with an Umbraco site from the command line

Look around
  status                       the site, the API user and what it may do
  schema [type[.property]]     the content model, one type, or one property's value format
  find <text>                  search content, media and types by name
  tree [id]                    the content tree
  get <id or path>             one document, media item or element
  browse                       all of that on one screen, for a person (a separate package)

Change content
  set <id or path> alias=value ...
  create <type> --parent <id> --name <name> alias=value ...
  publish, unpublish, trash <id or path>
  upload <file> [--parent <id>]

Everything else
  edit <resource> <id> path=value ...   change a few fields of a data type, template, type ...
  delivery [path or id]                 what the site's frontend gets
  api [words or operation id]           find any operation the site has
  call <operation id> name=value ...    call it

Set up (a person runs these)
  login [address]              save an API user for a site
  access <level>               read, write, delete or admin
  logout                       remove the saved credentials
  skill                        print the agent skill for this version

A write shows its plan first. In a terminal it then asks. Elsewhere it changes nothing until you add --yes.
Every command that reads takes --json, and --pick a,b.c for a few fields.
Use --site <name or address> for another site in umb.json.
"umb help <command>" has the details.
Exit codes: 1 Umbraco refused, 2 wrong usage, 3 sign-in, 4 network, 5 access level.
Report a problem: https://github.com/thebuilder/umbraco-cli/issues`

const values = `Values
  title=Hello            text
  title@da-DK=Hej        text for one culture, on a property that varies by culture
  count:=3               JSON
  body=@file.html        the content of a file (or - for stdin)
  grid.contentData[key=<id>].values[alias=heading].value=Hello    one place inside a value`

const writes = `  --yes          do it without asking
  --plan <id>    with --yes: stop if the plan is no longer the one with this id
  --no-input     never ask, only show the plan`

const output = `  --json         JSON, also in a terminal
  --pick a,b.c   only these fields. Lists are walked: --pick items.id,items.name
  --all          print a long result instead of saving it to a file`

const commands: Record<string, string> = {
  login: `umb login [address] [--name <site name>]

Asks for an API user's client id and secret and saves them for this user, outside the project. Adds the
address to umb.json. Needs a terminal. In CI, set UMBRACO_BASE_URL, UMBRACO_CLIENT_ID and
UMBRACO_CLIENT_SECRET, and optionally UMBRACO_API_KEY (Delivery API) and UMBRACO_ACCESS.`,
  access: `umb access <read|write|delete|admin> [--site <name>]

Sets how far agents may go on this site. Each level includes the ones before it. Local sites start with
delete, others with read. admin adds writes to users, user groups, security and the installation.
This stops mistakes. The API user's own permissions in Umbraco are the real limit.`,
  schema: `umb schema [type ...] [--media]
umb schema <type>.<property>

Without arguments: every type with its properties, editors, allowed blocks and allowed children.
With type.property: the JSON Schema for the value and the data type's settings.
${output}`,
  find: `umb find <text> [--kind document|media|element|document-type|media-type|data-type|member|template|dictionary] [--take 10]

  umb find harbour --kind media
${output}`,
  tree: `umb tree [id] [--media | --kind <resource>] [--depth 2] [--take 50]

--kind takes any resource with a tree, such as document-type, data-type or template.

  umb tree --depth 3
  umb tree --kind document-type
${output}`,
  get: `umb get <id or path> [--culture da-DK] [--raw] [--pick ...]

Takes an id, a path on the site such as /articles/first, or an address copied from the backoffice.
Shows the draft: a summary in a terminal, else JSON in the notation "umb set" takes. --raw is the
Management API's own response.

  umb get /articles/first
  umb get <id> --json --pick name,values.title
${output}`,
  set: `umb set <id or path> alias=value ... [--culture da-DK] [--name "New name"] [--publish]

Changes these values and leaves the rest as they are.

  umb set /articles/first title="New title" --publish

${values}

${writes}
  --publish      publish the changed cultures afterwards`,
  create: `umb create <type alias> --parent <id, path or root> --name <name> alias=value ... [--culture en-US] [--publish] [--kind document|element|media]

  umb create article --parent /articles/ --name "Second" title="Second"

${values}

${writes}`,
  publish: `umb publish <id or path> [--culture da-DK]

Publishes the unpublished changes, in every culture that has them or in one.
${writes}`,
  unpublish: `umb unpublish <id or path> [--culture da-DK]

${writes}`,
  trash: `umb trash <id or path>

Moves it to the recycle bin. The plan shows what refers to it.
${writes}`,
  upload: `umb upload <file> [alias=value ...] [--parent <folder id>] [--name <name>] [--type <media type>]

Creates a media item. The media type follows from the file extension unless --type names one.
${writes}`,
  edit: `umb edit <resource> <id> [path=value ...] [--add path:=json] [--unset path]

Reads the entity, changes these fields and saves all of it, because Umbraco's PUT replaces the whole
entity. Works for data-type, document-type, template, dictionary, webhook and every other resource that
can be read and saved by id. Types can be named by alias.

  umb edit document-type article 'properties[alias=title].name=Heading'
  umb edit data-type <id> --add 'values:={"alias":"maxChars","value":80}'
${writes}`,
  delivery: `umb delivery [path or id] [--media] [--culture da-DK] [--expand ...] [--fields ...] [--preview] [--start-item ...]
umb delivery [--fetch ...] [--filter ...] [--sort ...] [--take 10] [--skip 0]

What the Delivery API returns, for one item or a query.
  umb delivery --filter contentType:article --sort updateDate:desc --fields 'properties[title]'
${output}`,
  api: `umb api
umb api <words> [--take 20]
umb api <operation id> [--response]

Lists the operation groups, searches the operations, or shows one with its parameters and body. The list
comes from the site, so it fits its version and includes APIs from packages. --refresh reads it again.

  umb api redirect
  umb api PutDocumentById
${output}`,
  call: `umb call <operation id> name=value ... [--body <json, file or ->]
umb call <METHOD> </umbraco/... path> [name=value ...] [--body ...]

Calls any operation. Path, query and header parameters go by name. Repeat a name for a list.

  umb call GetRedirectManagement take=5
${writes}
${output}`,
  browse: `umb browse [--site live]

Browse the content tree, pages and media in the terminal. It changes nothing. It needs Node.js 24 and a
package of its own: npm install --global @thebuilder/umbraco-browse`,
  skill: `umb skill

Prints the agent skill for this version. To install it for your agent:

  npx skills add thebuilder/umbraco-cli`,
}

export const help = (command?: string) => (command && commands[command]) || overview
