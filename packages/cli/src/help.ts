// One short line each, so that all of it fits 50 columns. "umb help <command>" has the rest.
const overview = `umb - work with an Umbraco site

Read
  status                 the site and your access
  schema [type]          the content model
  find <text>            search by name
  tree [id]              the content tree
  get <id or path>       one item, or a type
  delivery [path]        what the frontend gets
  history <id>           a page's older versions
  browse                 look around on one screen
  open [id or path]      show it in your browser

Write
  set <id> alias=value   change an item, or a type
  create <type>          add an item
  block <action> <id>    blocks on a page
  type <action> <type>   make types and properties
  publish <id>           make the draft live
  unpublish <id>         take it offline
  move <id> <parent>     put it somewhere else
  copy <id> <parent>     copy it
  rollback <id> <n>      go back to a version
  trash <id>             move to the recycle bin
  upload <file>          add a media item
  batch <file>           many changes, one plan

Any other operation
  api [words]            search what the site has
  api <operation>        run one

Set up
  login [address]        save an API user
  use [site]             switch site, for you only
  logout                 forget the API user
  doctor                 find what is wrong
  access <level>         limit what agents may do
  skill                  a short guide for agents

Add --site <name> for another site, and --json for
JSON. "umb help <command>" has the options.
https://umb.thebuilder.dk`

/** The commands that a line of "umb batch" can be. */
export const inBatch = ['set', 'create', 'block', 'publish', 'unpublish', 'move', 'copy', 'trash', 'upload', 'rollback', 'type', 'api']

const values = `Values
  title=Hello            text
  title@da-DK=Hej        text for one culture, on a property that varies by culture
  count:=3               JSON
  body=@file.html        the content of a file, or of stdin with @-. HTML for rich text
  image=<media id>       a media or content picker takes ids, with a comma between several
  tags:=@tags.json       JSON from a file
  grid.contentData[key=<id>].values[alias=heading].value=Hello
    one place inside a value`

const writes = `  --yes          do it without asking
  --plan <id>    do what the plan with this id said, and stop if something changed since
  --no-input     never ask, only show the plan
  --json         the plan and the result as JSON, without asking`

const output = `  --json         JSON, also in a terminal
  --pick a,b.c   only these fields. Lists are walked: --pick items.id,items.name
  --all          print a long result instead of saving it to a file`

const commands: Record<string, string> = {
  login: `umb login [address] [--name <site name>]

Asks for an API user's client id and secret and saves them for this user, outside the project. Adds the
address to umb.json. Needs a terminal. In CI, set UMBRACO_BASE_URL, UMBRACO_CLIENT_ID and
UMBRACO_CLIENT_SECRET, and optionally UMBRACO_API_KEY (Delivery API) and UMBRACO_ACCESS.`,
  use: `umb use [name]

Switches to another site in umb.json, for you in this project. Without a name you pick from a list. It
stays until you switch again. Agents do not follow: they use the default in umb.json, or --site.

In your home folder it picks from the sites you are signed in to. Projects below it do not follow.

  umb use live`,
  logout: `umb logout [--site <name>]

Removes the credentials that "umb login" saved for this site, and its cached token.`,
  status: `umb status [--site <name>] [--refresh]

The site, its version, the API user, your access level and whether the Delivery API is on. --refresh reads
the site's API documents again.
${output}`,
  access: `umb access <read|write|delete|admin> [--site <name>]

Sets how far agents may go on this site. Each level includes the ones before it. Local sites start with
delete, others with read. admin adds writes to users, user groups, security and the installation.

  read     change nothing
  write    create, change, publish, unpublish, and move to the recycle bin
  delete   delete for good
  admin    everything

With credentials from the environment, set UMBRACO_ACCESS instead. Next to saved credentials that variable
can only lower the level.
This stops mistakes. The API user's own permissions in Umbraco are the real limit.`,
  schema: `umb schema [type ...] [--media]
umb schema <type>.<property>

Without arguments: every type with its properties, editors, allowed blocks and allowed children.
With type.property: the JSON Schema for the value, the data type's settings, and a shorter way to set it.
${output}`,
  find: `umb find <text> [--kind document|media|element|document-type|media-type|data-type|member|template]
               [--take 10]

  umb find harbour --kind media
${output}`,
  tree: `umb tree [id or path] [--media | --kind <resource>] [--depth 2] [--take 50]

--kind takes any resource with a tree, such as document-type, data-type, template or dictionary.

  umb tree --depth 3
  umb tree --kind document-type
${output}`,
  get: `umb get <id or path> [--culture da-DK] [--raw] [--pick ...]
umb get <resource> <id> [--pick ...]

Takes an id, a path on the site such as /articles/first, or an address copied from the backoffice.
Shows the draft: a summary in a terminal, else JSON in the notation "umb set" takes. --culture leaves out the
other languages. --raw is the
Management API's own response.

  umb get /articles/first
  umb get <id> --json --pick name,values.title

With a resource it shows a type or anything else with an id, such as data-type, template, dictionary or webhook.
Types can be named by alias.

  umb get document-type article
${output}`,
  set: `umb set <id or path> alias=value ... [--culture da-DK] [--name "New name"] [--publish]
umb set <resource> <id> path=value ... [--add path:=json] [--unset path]

Changes these values and leaves the rest as they are. A path finds a published page. Use the id for a
draft.

  umb set /articles/first title="New title" --publish

${values}

${writes}
  --publish      publish the changed cultures afterwards, with any earlier draft changes in them

With a resource it changes a type or anything else that can be read and saved by id, such as data-type, template,
dictionary or webhook. The fields are those of "umb get <resource> <id>", and the rest stays as it is. Types can be
named by alias.

  umb set document-type article 'properties[alias=title].name=Heading'
  umb set data-type <id> --add 'values:={"alias":"maxChars","value":80}'

Write a key that holds a dot as ["Umbraco.BlockList"].`,
  create: `umb create <type alias> --parent <id, path or root> --name <name> alias=value ... [--culture en-US] [--publish] [--kind document|element|media]

  umb create article --parent /articles/ --name "Second" title="Second"

Prints the id of the new item. An element goes in a library folder.

${values}

${writes}`,
  block: `umb block list <id or path> <property>
umb block add <id or path> <property> <type or library id> alias=value ... [--before <block> | --after <block> | --in <block>.<area>]
umb block set <id or path> <property> <block> alias=value ...
umb block move <id or path> <property> <block> --before <block> | --after <block> | --in <block>.<area>
umb block remove <id or path> <property> <block>
umb block share <id or path> <property> <block> --name <name> [--parent <folder id>]
umb block unshare <id or path> <property> <block>

Works on a block list, a block grid, a single block and the blocks in rich text. <block> is its number in the
list, or its key. A new block goes last. Write settings as settings.alias=value.

  umb block list /blocks sections
  umb block add /blocks sections heroBlock heading="Hello" --before 1
  umb block add /blocks grid heroBlock heading="Left side" --in 1.left
  umb block add /blocks sections.2.items teaserBlock heading="A list inside block 2"

On Umbraco 19 a block can show an item from the library, the same one on many pages. "add" with the item's id shows
it. "share" moves the content of a block to the library and shows it from there. "unshare" gives the block a copy of
its own. "umb set <library id>" changes the item for every page.

  umb block share /blocks sections 2 --name "Call us"
  umb block add /articles/first sections <library id>

${values}

${writes}
  --publish      publish the page afterwards
  --culture      the language, on a page that has several`,
  type: `umb type create <alias> alias=<data type> ... [--name <name>] [--icon <icon>] [--parent <folder id>]
                [--element] [--library] [--at-root]
umb type add <type> alias=<data type> ... [--tab <name>] [--group <name>]
umb type allow <parent type> <type> ...

"create" makes a document type, "add" gives a type more properties, and "allow" lets pages of one type be created
below another. Name a data type as the backoffice does, or by id. "umb tree --kind data-type" lists them.

  umb type create event heading=Textstring date="Date Picker" --required heading
  umb type add article byline=Textstring --group Author
  umb type allow home event

  --tab, --group         where the new properties go. A new name makes a new one
  --required a,b         these new properties must have a value
  --per-culture a,b      these new properties vary by culture, and so does a new type
  --element              a type for blocks
  --library              its content can be in the library, on Umbraco 18 and later
  --at-root              its pages can be at the top of the tree
${writes}`,
  batch: `umb batch <file, text or -> [--from <line>] [--continue-on-error]

Many changes with one plan. Each line is a command as you would run it, without "umb":
${inBatch.join(', ')}.

  umb batch changes.txt

With this in changes.txt:

  set /articles/first title="New title" --publish
  create article --parent /articles/ --name "Third" title="Third"
  trash <id>

"umb batch -" reads the lines from stdin, and one quoted argument can hold them too. Both are saved to a file, so the
command that runs the plan is short.

When a line cannot run, nothing is changed. Each line is planned from the site as it is now. So put what belongs to one
item in one line, use what a line creates in the next batch, and publish a parent before the pages below it.

If something changed since the plan, nothing is done: make the plan again. If a line fails or its content changes during
the run, it stops there and says how to go on.

With --continue-on-error it does the other lines too. It ends with what failed, a command that tries only those lines
again, and an exit code that is not 0. It still stops when the site does not answer or the sign-in is refused.

Quotes work as in a shell, and nothing else does: no variables, no pipes. Put a Windows path in quotes. A line can also
be JSON, such as ["set", "<id>", "title=It's \\"new\\""]. # starts a comment on a line of its own. A file in
alias=@file is read from the folder you are in.

${writes}
  --from <line>  leave out the lines before this one
  --continue-on-error
                 go on with the other lines when one fails`,
  move: `umb move <id or path> <new parent or root>

Moves a page, a media item or a library element, with everything below it.
${writes}`,
  copy: `umb copy <id or path> <parent or root> [--below]

Copies a page or a library element. The copy is a draft. --below copies the pages below it too.
${writes}`,
  publish: `umb publish <id or path> [--culture da-DK]

Publishes the unpublished changes, in every culture that has them or in one. The plan shows what visitors
will see change.
${writes}`,
  unpublish: `umb unpublish <id or path> [--culture da-DK]

Takes it offline, and everything below it. The plan shows what refers to it.
${writes}`,
  history: `umb history <id or path> [version] [--culture da-DK] [--take 10]

The versions of a page or a library element, the newest first, and what each one changed. With a number or an id it
shows that version. On a page with several languages each one has its own history, so name one.

  umb history /articles/first
  umb history /articles/first 3
${output}`,
  rollback: `umb rollback <id or path> <version> [--culture da-DK] [--publish]

Puts the content of an earlier version in the draft. "umb history" has the numbers. The plan shows what changes,
also the values that all languages share, which go back too.

  umb rollback /articles/first 3
${writes}
  --publish      publish it afterwards`,
  trash: `umb trash <id or path>

Moves it and everything below it to the recycle bin. The plan shows what refers to it.
${writes}`,
  upload: `umb upload <file> [alias=value ...] [--parent <folder id>] [--name <name>] [--type <media type>]

Creates a media item. The media type follows from the file extension unless --type names one.
${writes}`,
  delivery: `umb delivery [path or id] [--media] [--culture da-DK] [--expand ...] [--fields ...] [--preview] [--start-item ...]
umb delivery [--fetch ...] [--filter ...] [--sort ...] [--take 10] [--skip 0]

What the Delivery API returns, for one item or a query.
  umb delivery --filter contentType:article --sort updateDate:desc --fields 'properties[title]'
${output}`,
  api: `umb api
umb api <words> [--take 20]
umb api <operation id> --help [--response]
umb api <operation id> name=value ... [--body <json, file or ->]
umb api <METHOD> </umbraco/... path> [name=value ...] [--body ...]

Lists the operation groups, searches the operations, explains one with its parameters and body, or runs it. The list
comes from the site, so it fits its version and includes APIs from packages. --refresh reads it again.

  umb api redirect
  umb api GetRedirectManagement take=5
  umb api PutDocumentById --help

Path, query and header parameters go by name. Repeat a name for a list.
The id of a plan covers what you send, not what is on the site.
${writes}
  --pick a,b.c   only these fields of the answer
  --all          print a long result instead of saving it to a file`,
  open: `umb open [id or path] [--published] [--culture da-DK]

Opens the item in the backoffice, or the backoffice itself. --published opens the page as visitors see it. An agent
gets the address, and nothing opens.

  umb open /articles/first
  umb open /articles/first --published`,
  doctor: `umb doctor [--site <name>]

Checks umb.json, the site, your sign-in, the APIs and the installed versions, and says how to fix what is wrong. It
changes nothing on the site, and ends with exit code 1 when there is a problem.
${output}`,
  browse: `umb browse [--site live]

Browse the content tree, pages and media in the terminal, change simple values and publish. It needs
Node.js 24 and a package of its own: npm install --global @thebuilder/umb-browse`,
  skill: `umb skill

Prints a guide for agents that fits this version. An agent can also have it as a skill, so it knows the commands
before it needs them. That is optional:

  npx skills add thebuilder/umb`,
}

export const topics = Object.keys(commands)
export const help = (command?: string) => (command && commands[command]) || overview
