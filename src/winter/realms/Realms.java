package winter.realms;

import com.google.gson.*;
import com.google.gson.reflect.TypeToken;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.java.JavaPlugin;
import xyz.jpenilla.squaremap.api.SquaremapProvider;

import java.io.*;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.time.Duration;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class Realms extends JavaPlugin implements Listener {

    /** One kingdom / empire / region / city / landmark / road. */
    static final class Realm {
        String id, name, type, color, world, desc;
        String king, flag, icon, event;
        List<String> members, wars, allies;
        List<double[]> points;  // corners (areas) or line points (roads)
        List<int[]> claims;     // claimed chunks [cx, cz]
        Double x, z;            // pins (city / landmark)
    }

    static final Set<String> TYPES = Set.of("kingdom", "empire", "region", "city", "landmark", "road");
    static final Set<String> AREA = Set.of("kingdom", "empire", "region", "city");
    static final Pattern HEX = Pattern.compile("#[0-9a-fA-F]{6}");
    static final Pattern PLAYER = Pattern.compile("[A-Za-z0-9_.]{1,20}");
    static final Map<String, String> COLORS = Map.ofEntries(
            Map.entry("red", "#e53935"), Map.entry("blue", "#1e88e5"), Map.entry("green", "#43a047"), Map.entry("yellow", "#fdd835"),
            Map.entry("purple", "#8e24aa"), Map.entry("orange", "#fb8c00"), Map.entry("pink", "#ec407a"), Map.entry("aqua", "#00acc1"),
            Map.entry("white", "#fafafa"), Map.entry("black", "#212121"), Map.entry("gold", "#ffb300"), Map.entry("gray", "#757575"),
            Map.entry("brown", "#6d4c41"), Map.entry("lime", "#c0ca33"));

    private final Gson gson = new GsonBuilder().setPrettyPrinting().create();
    private final Gson compact = new Gson();
    private final Object lock = new Object();
    private List<Realm> realms = new ArrayList<>();
    private File dataFile, historyDir, tokenFile;
    private Path webDir;
    private HttpServer http;
    private String password;
    private int badTries = 0; private long badWindow = 0, lockedUntil = 0;
    private final Map<String, UUID> tokens = new HashMap<>(); // personal map links: token -> player
    private volatile String eventsJson = "[]";

    private final Map<UUID, Realm> drawing = new HashMap<>();
    private final Map<UUID, String> lastInside = new HashMap<>();

    // manhunt: hide the santa from the web map, show every 5 minutes for 15 seconds
    private long manhuntStart = 0;
    private final Set<UUID> mapHidden = new HashSet<>();

    @Override
    public void onEnable() {
        saveDefaultConfig();
        password = getConfig().getString("editor-password", "");
        if (password == null || password.isBlank()) {
            password = randomCode(10);
            getConfig().set("editor-password", password);
            saveConfig();
        }
        dataFile = new File(getDataFolder(), "realms.json");
        historyDir = new File(getDataFolder(), "history");
        tokenFile = new File(getDataFolder(), "map-links.json");
        webDir = getDataFolder().toPath().getParent().resolve("squaremap").resolve("web").toAbsolutePath().normalize();
        load();
        loadTokens();
        getServer().getPluginManager().registerEvents(this, this);
        startWeb();
        Bukkit.getScheduler().runTaskTimerAsynchronously(this, this::fetchEvents, 40L, 20L * 60);
        Bukkit.getScheduler().runTaskTimer(this, this::manhuntTick, 20L, 20L);
    }

    @Override
    public void onDisable() {
        if (http != null) http.stop(0);
        stopManhunt();
    }

    private static String randomCode(int n) {
        String abc = "abcdefghjkmnpqrstuvwxyz23456789";
        SecureRandom r = new SecureRandom();
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < n; i++) sb.append(abc.charAt(r.nextInt(abc.length())));
        return sb.toString();
    }

    // ------------------------------------------------------------------ data

    private void load() {
        synchronized (lock) {
            if (!dataFile.exists()) { realms = new ArrayList<>(); return; }
            try (Reader r = new InputStreamReader(new FileInputStream(dataFile), StandardCharsets.UTF_8)) {
                List<Realm> l = gson.fromJson(r, new TypeToken<List<Realm>>() {}.getType());
                realms = l == null ? new ArrayList<>() : new ArrayList<>(l);
            } catch (Exception e) { getLogger().warning("Could not read realms.json: " + e.getMessage()); }
        }
    }

    private void save() {
        String json;
        synchronized (lock) { json = gson.toJson(realms); }
        try {
            getDataFolder().mkdirs();
            Path tmp = dataFile.toPath().resolveSibling("realms.json.tmp");
            Files.writeString(tmp, json, StandardCharsets.UTF_8);
            Files.move(tmp, dataFile.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            historyDir.mkdirs(); // one snapshot per day for the history slider
            Files.writeString(new File(historyDir, LocalDate.now(ZoneId.of("Europe/Bucharest")) + ".json").toPath(), json, StandardCharsets.UTF_8);
        } catch (IOException e) { getLogger().warning("Could not save realms.json: " + e.getMessage()); }
    }

    private void loadTokens() {
        if (!tokenFile.exists()) return;
        try (Reader r = new InputStreamReader(new FileInputStream(tokenFile), StandardCharsets.UTF_8)) {
            Map<String, String> m = compact.fromJson(r, new TypeToken<Map<String, String>>() {}.getType());
            if (m != null) m.forEach((k, v) -> { try { tokens.put(k, UUID.fromString(v)); } catch (Exception ignored) {} });
        } catch (Exception e) { getLogger().warning("Could not read map-links.json"); }
    }

    private void saveTokens() {
        Map<String, String> m = new HashMap<>();
        synchronized (tokens) { tokens.forEach((k, v) -> m.put(k, v.toString())); }
        try { getDataFolder().mkdirs(); Files.writeString(tokenFile.toPath(), compact.toJson(m), StandardCharsets.UTF_8); }
        catch (IOException e) { getLogger().warning("Could not save map-links.json"); }
    }

    private static boolean badList(List<String> l, int max, Pattern p, int len) {
        if (l == null) return false;
        if (l.size() > max) return true;
        for (String s : l) if (s == null || s.length() > len || (p != null && !p.matcher(s).matches())) return true;
        return false;
    }
    private static boolean badPoint(double[] p) {
        return p == null || p.length != 2 || !Double.isFinite(p[0]) || !Double.isFinite(p[1]) || Math.abs(p[0]) > 3e7 || Math.abs(p[1]) > 3e7;
    }

    /** Checks a realm from the website or a command. Returns an error, or null when it is fine. */
    static String check(Realm r) {
        if (r == null) return "empty realm";
        if (r.name == null || r.name.isBlank() || r.name.length() > 48) return "name must be 1-48 letters";
        if (r.type == null || !TYPES.contains(r.type)) return "unknown type";
        if (r.color == null || !HEX.matcher(r.color).matches()) return "bad color";
        if (r.world == null || r.world.length() > 64) return "bad world";
        if (r.desc != null && r.desc.length() > 500) return "description too long";
        if (r.id == null || r.id.length() > 40) return "bad id";
        if (r.king != null && !r.king.isEmpty() && !PLAYER.matcher(r.king).matches()) return "bad king name";
        if (r.flag != null && r.flag.length() > 16) return "flag too long";
        if (r.icon != null && r.icon.length() > 16) return "icon too long";
        if (r.event != null && r.event.length() > 80) return "event name too long";
        if (badList(r.members, 300, PLAYER, 20)) return "bad member list";
        if (badList(r.wars, 100, null, 40) || badList(r.allies, 100, null, 40)) return "bad war/ally list";
        if (r.claims != null) {
            if (r.claims.size() > 20000) return "too many claimed chunks";
            for (int[] c : r.claims) if (c == null || c.length != 2 || Math.abs(c[0]) > 2_000_000 || Math.abs(c[1]) > 2_000_000) return "bad claim";
        }
        boolean hasPts = r.points != null && !r.points.isEmpty();
        if (hasPts) {
            if (r.points.size() > 2000) return "too many corners";
            for (double[] p : r.points) if (badPoint(p)) return "bad corner";
        }
        switch (r.type) {
            case "road" -> {
                if (!hasPts || r.points.size() < 2) return "a road needs at least 2 points";
                r.x = null; r.z = null; r.claims = null;
            }
            case "landmark" -> {
                if (r.x == null || r.z == null || !Double.isFinite(r.x) || !Double.isFinite(r.z)) return "landmark needs a spot";
                r.points = null; r.claims = null;
            }
            case "city" -> {
                if (hasPts) { if (r.points.size() < 3) return "needs 3 corners"; r.x = null; r.z = null; }
                else if (r.claims != null && !r.claims.isEmpty()) { r.x = null; r.z = null; }
                else if (r.x == null || r.z == null || !Double.isFinite(r.x) || !Double.isFinite(r.z)) return "city needs a spot";
            }
            default -> {
                boolean claims = r.claims != null && !r.claims.isEmpty();
                if (!claims && (!hasPts || r.points.size() < 3)) return "needs 3 corners";
                if (hasPts && r.points.size() < 3) return "needs 3 corners";
                r.x = null; r.z = null;
            }
        }
        return null;
    }

    private Realm find(String name) {
        synchronized (lock) {
            for (Realm r : realms) if (r.name.equalsIgnoreCase(name)) return r;
        }
        return null;
    }

    // ------------------------------------------------------------------ BlockHost events (read only, for the map banner)

    private void fetchEvents() {
        try {
            Path serverDir = getDataFolder().toPath().toAbsolutePath().getParent().getParent();
            Path inst = serverDir.getParent().getParent().resolve("instance.json");
            if (!Files.exists(inst)) return;
            JsonObject o = JsonParser.parseString(Files.readString(inst)).getAsJsonObject();
            String base = "http://127.0.0.1:" + o.get("port").getAsString();
            HttpClient c = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
            String page = c.send(HttpRequest.newBuilder(URI.create(base + "/?boot=" + o.get("boot").getAsString())).timeout(Duration.ofSeconds(8)).build(),
                    HttpResponse.BodyHandlers.ofString()).body();
            Matcher m = Pattern.compile("([0-9a-f]{48})").matcher(page);
            if (!m.find()) return;
            String body = c.send(HttpRequest.newBuilder(URI.create(base + "/api/servers/" + serverDir.getFileName() + "/events"))
                    .header("x-blockhost-token", m.group(1)).timeout(Duration.ofSeconds(8)).build(), HttpResponse.BodyHandlers.ofString()).body();
            JsonElement el = JsonParser.parseString(body);
            if (el.isJsonPrimitive()) el = JsonParser.parseString(el.getAsString());
            if (el.isJsonObject() && el.getAsJsonObject().has("events")) el = el.getAsJsonObject().get("events");
            if (!el.isJsonArray()) return;
            JsonArray out = new JsonArray();
            for (JsonElement e : el.getAsJsonArray()) { // only name, time and days: never the commands
                JsonObject ev = e.getAsJsonObject();
                if (ev.has("on") && !ev.get("on").getAsBoolean()) continue;
                JsonObject s = new JsonObject();
                s.addProperty("name", ev.get("name").getAsString());
                s.addProperty("time", ev.get("time").getAsString());
                s.add("days", ev.has("days") ? ev.get("days") : new JsonArray());
                out.add(s);
            }
            eventsJson = compact.toJson(out);
        } catch (Exception ignored) { }
    }

    // ------------------------------------------------------------------ homes (for personal map links)

    private String homesJson(UUID u) {
        File db = new File(getDataFolder().getParentFile(), "EssentialsC/databases/users.db");
        JsonArray out = new JsonArray();
        if (!db.isFile()) return "[]";
        Properties props = new Properties();
        props.setProperty("open_mode", "1"); // read only
        try {
            Class.forName("org.sqlite.JDBC");
            try (Connection con = DriverManager.getConnection("jdbc:sqlite:" + db.getAbsolutePath(), props);
                 PreparedStatement ps = con.prepareStatement("SELECT name, world, x, z FROM homes WHERE uuid = ?")) {
                ps.setString(1, u.toString());
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        JsonObject h = new JsonObject();
                        h.addProperty("name", rs.getString(1));
                        World w = Bukkit.getWorld(rs.getString(2));
                        h.addProperty("world", w != null ? w.getKey().toString() : rs.getString(2));
                        h.addProperty("x", Math.round(rs.getDouble(3)));
                        h.addProperty("z", Math.round(rs.getDouble(4)));
                        out.add(h);
                    }
                }
            }
        } catch (Exception e) { getLogger().warning("Could not read homes: " + e.getMessage()); }
        return compact.toJson(out);
    }

    // ------------------------------------------------------------------ website

    private void startWeb() {
        int port = getConfig().getInt("web-port", 8125);
        try {
            http = HttpServer.create(new InetSocketAddress(port), 0);
            http.createContext("/", this::handle);
            http.setExecutor(Executors.newFixedThreadPool(4));
            http.start();
            getLogger().info("Map website running on port " + port);
        } catch (IOException e) { getLogger().severe("Could not start map website on port " + port + ": " + e.getMessage()); }
    }

    private void handle(HttpExchange ex) throws IOException {
        try {
            String path = ex.getRequestURI().getPath();
            String method = ex.getRequestMethod();
            ex.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
            if (method.equals("GET")) {
                switch (path) {
                    case "/realms/data.json" -> {
                        String json; synchronized (lock) { json = compact.toJson(realms); }
                        sendText(ex, 200, "application/json; charset=utf-8", json); return;
                    }
                    case "/realms/events.json" -> { sendText(ex, 200, "application/json; charset=utf-8", eventsJson); return; }
                    case "/realms/history.json" -> {
                        List<String> days = new ArrayList<>();
                        File[] fs = historyDir.listFiles((d, n) -> n.matches("\\d{4}-\\d{2}-\\d{2}\\.json"));
                        if (fs != null) for (File f : fs) days.add(f.getName().substring(0, 10));
                        Collections.sort(days);
                        sendText(ex, 200, "application/json; charset=utf-8", compact.toJson(days)); return;
                    }
                    case "/realms/me.json" -> {
                        String q = ex.getRequestURI().getQuery();
                        String tok = q != null && q.startsWith("t=") ? q.substring(2) : "";
                        UUID u; synchronized (tokens) { u = tokens.get(tok); }
                        if (u == null || tok.length() < 16) { sendText(ex, 404, "text/plain", "Unknown link"); return; }
                        String name = Bukkit.getOfflinePlayer(u).getName();
                        JsonObject o = new JsonObject();
                        o.addProperty("name", name == null ? "?" : name);
                        o.add("homes", JsonParser.parseString(homesJson(u)));
                        sendText(ex, 200, "application/json; charset=utf-8", compact.toJson(o)); return;
                    }
                    case "/realms/editor.js" -> {
                        File override = new File(getDataFolder(), "editor.js"); // lets the editor be updated without a restart
                        if (override.isFile()) { send(ex, 200, "text/javascript; charset=utf-8", Files.readAllBytes(override.toPath()), true); return; }
                        try (InputStream in = getResource("web/editor.js")) { send(ex, 200, "text/javascript; charset=utf-8", in.readAllBytes(), true); }
                        return;
                    }
                    case "/realms/icon.png" -> {
                        File icon = new File(Bukkit.getWorldContainer(), "server-icon.png");
                        if (icon.isFile()) send(ex, 200, "image/png", Files.readAllBytes(icon.toPath()), false);
                        else sendText(ex, 404, "text/plain", "none");
                        return;
                    }
                    default -> {
                        if (path.matches("/realms/history/\\d{4}-\\d{2}-\\d{2}\\.json")) {
                            File f = new File(historyDir, path.substring("/realms/history/".length()));
                            if (f.isFile()) send(ex, 200, "application/json; charset=utf-8", Files.readAllBytes(f.toPath()), true);
                            else sendText(ex, 404, "text/plain", "none");
                            return;
                        }
                    }
                }
            }
            if (path.equals("/realms/upload") && method.equals("POST")) { // build files for OrbitalWolves Worker Nulls
                if (!passwordOk(ex.getRequestHeaders().getFirst("X-Realms-Password"))) {
                    sendText(ex, 403, "text/plain", "Wrong password (or too many tries, wait a minute)."); return;
                }
                String q = ex.getRequestURI().getRawQuery();
                String name = q != null && q.startsWith("name=") ? java.net.URLDecoder.decode(q.substring(5), StandardCharsets.UTF_8) : "";
                name = name.replace(' ', '_');
                String low = name.toLowerCase(Locale.ROOT);
                if (!name.matches("[A-Za-z0-9_.()\\-]{1,80}") || name.contains("..")
                        || !(low.endsWith(".litematic") || low.endsWith(".schem") || low.endsWith(".nbt"))) {
                    sendText(ex, 400, "text/plain", "Bad file name. Use letters, numbers, - and _, ending in .litematic, .schem or .nbt"); return;
                }
                byte[] body = ex.getRequestBody().readNBytes(20_000_001);
                if (body.length > 20_000_000) { sendText(ex, 413, "text/plain", "Too big (max 20 MB)."); return; }
                if (body.length < 3 || (body[0] & 0xFF) != 0x1F || (body[1] & 0xFF) != 0x8B) {
                    sendText(ex, 400, "text/plain", "That is not a real build file."); return;
                }
                File dir = new File(getDataFolder().getParentFile(), "OrbitalWolves/schematics");
                dir.mkdirs();
                Files.write(new File(dir, name).toPath(), body);
                getLogger().info("Build file uploaded on the website: " + name + " (" + body.length / 1024 + " KB)");
                sendText(ex, 200, "text/plain", "Uploaded! In game: /worker build " + name.substring(0, name.lastIndexOf('.')));
                return;
            }
            if ((path.equals("/realms/save") || path.equals("/realms/login")) && method.equals("POST")) {
                if (!passwordOk(ex.getRequestHeaders().getFirst("X-Realms-Password"))) {
                    sendText(ex, 403, "text/plain", "Wrong password (or too many tries, wait a minute)."); return;
                }
                if (path.equals("/realms/login")) { sendText(ex, 200, "text/plain", "ok"); return; }
                byte[] body = ex.getRequestBody().readNBytes(4_000_001);
                if (body.length > 4_000_000) { sendText(ex, 413, "text/plain", "Too big"); return; }
                List<Realm> incoming;
                try { incoming = compact.fromJson(new String(body, StandardCharsets.UTF_8), new TypeToken<List<Realm>>() {}.getType()); }
                catch (Exception e) { sendText(ex, 400, "text/plain", "Bad data"); return; }
                if (incoming == null || incoming.size() > 3000) { sendText(ex, 400, "text/plain", "Bad data"); return; }
                for (Realm r : incoming) {
                    String err = check(r);
                    if (err != null) { sendText(ex, 400, "text/plain", "Bad realm " + (r == null ? "" : r.name) + ": " + err); return; }
                }
                List<String[]> changes;
                synchronized (lock) { changes = warChanges(realms, incoming); realms = new ArrayList<>(incoming); }
                save();
                if (!changes.isEmpty()) Bukkit.getScheduler().runTask(this, () -> { for (String[] c : changes) announce(c[0].equals("war"), c[1], c[2]); });
                sendText(ex, 200, "text/plain", "saved");
                return;
            }
            if (!method.equals("GET") && !method.equals("HEAD")) { sendText(ex, 405, "text/plain", "Method not allowed"); return; }
            if (path.equals("/") || path.equals("/index.html")) { sendIndex(ex); return; }
            serveStatic(ex, path);
        } catch (Exception e) {
            try { sendText(ex, 500, "text/plain", "Error"); } catch (Exception ignored) {}
        } finally { ex.close(); }
    }

    private synchronized boolean passwordOk(String given) {
        long now = System.currentTimeMillis();
        if (now < lockedUntil) return false;
        boolean ok = given != null && MessageDigest.isEqual(given.getBytes(StandardCharsets.UTF_8), password.getBytes(StandardCharsets.UTF_8));
        if (!ok) {
            if (now - badWindow > 60_000) { badWindow = now; badTries = 0; }
            if (++badTries >= 10) { lockedUntil = now + 60_000; getLogger().warning("Too many wrong map editor passwords, editing locked for 1 minute."); }
        }
        return ok;
    }

    private void sendIndex(HttpExchange ex) throws IOException {
        Path idx = webDir.resolve("index.html");
        if (!Files.exists(idx)) { sendText(ex, 503, "text/plain", "Map not ready yet"); return; }
        String html = Files.readString(idx, StandardCharsets.UTF_8);
        // grab the map object as squaremap makes it, then load the realms layer + editor
        String hook = "<script>(function(){var real;Object.defineProperty(window,'L',{configurable:true,get:function(){return real},set:function(v){real=v;"
                + "if(v&&v.Map&&!v.__realmsHook){v.__realmsHook=1;v.Map.addInitHook(function(){if(!window.REALMS_MAP)window.REALMS_MAP=this;});}}});})();</script>"
                + "<link rel=\"icon\" href=\"realms/icon.png\"><script src=\"realms/editor.js\" defer></script>";
        html = html.replace("<title></title>", "<title>Winter Wonderland Map</title>");
        html = html.replaceAll("(?i)<link rel=\"shortcut icon\"[^>]*>", "");
        html = html.replaceFirst("(?i)<head>", "<head>" + hook);
        send(ex, 200, "text/html; charset=utf-8", html.getBytes(StandardCharsets.UTF_8), true);
    }

    private void serveStatic(HttpExchange ex, String path) throws IOException {
        String rel = path.startsWith("/") ? path.substring(1) : path;
        if (rel.contains("..") || rel.contains("\\") || rel.contains(":")) { sendText(ex, 404, "text/plain", "Not found"); return; }
        Path f = webDir.resolve(rel).toAbsolutePath().normalize();
        if (!f.startsWith(webDir) || !Files.isRegularFile(f)) { sendText(ex, 404, "text/plain", "Not found"); return; }
        String n = f.getFileName().toString().toLowerCase(Locale.ROOT);
        String type = n.endsWith(".png") ? "image/png" : n.endsWith(".js") ? "text/javascript" : n.endsWith(".css") ? "text/css"
                : n.endsWith(".json") ? "application/json" : n.endsWith(".ico") ? "image/x-icon" : n.endsWith(".html") ? "text/html"
                : n.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
        send(ex, 200, type, Files.readAllBytes(f), n.endsWith(".json"));
    }

    private static void sendText(HttpExchange ex, int code, String type, String body) throws IOException {
        send(ex, code, type, body.getBytes(StandardCharsets.UTF_8), true);
    }
    private static void send(HttpExchange ex, int code, String type, byte[] body, boolean noCache) throws IOException {
        ex.getResponseHeaders().set("Content-Type", type);
        ex.getResponseHeaders().set("Cache-Control", noCache ? "no-store" : "max-age=60");
        if (ex.getRequestMethod().equals("HEAD")) { ex.sendResponseHeaders(code, -1); return; }
        ex.sendResponseHeaders(code, body.length);
        try (OutputStream os = ex.getResponseBody()) { os.write(body); }
    }

    // ------------------------------------------------------------------ manhunt (hide the santa on the web map)

    private void startManhunt() { stopManhunt(); manhuntStart = System.currentTimeMillis(); }

    private void stopManhunt() {
        manhuntStart = 0;
        try {
            var pm = SquaremapProvider.get().playerManager();
            for (UUID u : mapHidden) pm.show(u, false);
        } catch (Exception ignored) {}
        mapHidden.clear();
    }

    private void manhuntTick() {
        if (manhuntStart == 0) return;
        long secs = (System.currentTimeMillis() - manhuntStart) / 1000;
        boolean reveal = secs >= 300 && secs % 300 < 15; // 15 s every 5 minutes
        try {
            var pm = SquaremapProvider.get().playerManager();
            for (Player p : Bukkit.getOnlinePlayers()) {
                boolean santa = p.getScoreboardTags().contains("santa");
                UUID u = p.getUniqueId();
                if (santa && !reveal) { pm.hide(u, false); mapHidden.add(u); }
                else if (mapHidden.contains(u)) { pm.show(u, false); if (!santa) mapHidden.remove(u); }
            }
        } catch (Exception ignored) {}
        if (secs > 3 * 3600) stopManhunt(); // safety
    }

    // ------------------------------------------------------------------ commands

    private static String worldKey(Location l) { return l.getWorld().getKey().toString(); }
    private static Component msg(String s) { return Component.text(s, NamedTextColor.AQUA); }
    private static Component err(String s) { return Component.text(s, NamedTextColor.RED); }
    private static String nice(String n) { return n.replace('_', ' '); }

    private String color(String given, String type) {
        if (given != null) {
            String g = given.toLowerCase(Locale.ROOT);
            if (COLORS.containsKey(g)) return COLORS.get(g);
            if (HEX.matcher(given).matches()) return given;
            if (HEX.matcher("#" + given).matches()) return "#" + given;
        }
        return switch (type) { case "kingdom" -> COLORS.get("purple"); case "empire" -> COLORS.get("red"); case "region" -> COLORS.get("blue"); default -> COLORS.get("gold"); };
    }

    private boolean canManage(CommandSender s, Realm r) {
        return s.hasPermission("realms.edit") || (s instanceof Player p && r.king != null && r.king.equalsIgnoreCase(p.getName()));
    }

    private void help(CommandSender s) {
        s.sendMessage(msg("--- Realms (web map) ---"));
        s.sendMessage(msg("/realm here | list | info <name> | mymap (your personal map link)"));
        s.sendMessage(msg("Kings: /realm claim [realm] | unclaim [realm] | member add|remove <realm> <player> | flag <realm> <emoji>"));
        if (s.hasPermission("realms.edit")) {
            s.sendMessage(msg("/realm kingdom|empire|region <name> [color] - start drawing one"));
            s.sendMessage(msg("/realm point | undo | finish | cancel"));
            s.sendMessage(msg("/realm city <name> [color] - city pin where you stand"));
            s.sendMessage(msg("/realm king <realm> <player> | color <name> <color> | desc <name> <text> | delete <name>"));
            s.sendMessage(msg("/realm manhunt start|stop | password"));
            s.sendMessage(msg("/realm war <realm> <realm> | peace <realm> <realm> | wars"));
            s.sendMessage(msg("Use _ for spaces in names. Colors: " + String.join(", ", new TreeSet<>(COLORS.keySet())) + " or #hex"));
        }
    }

    /** The realm a player is king of (or the one named). */
    private Realm kingRealm(Player p, String[] a, int idx) {
        if (a.length > idx) return find(a[idx]);
        synchronized (lock) {
            for (Realm r : realms) if (r.king != null && r.king.equalsIgnoreCase(p.getName()) && AREA.contains(r.type) && !"city".equals(r.type)) return r;
            for (Realm r : realms) if (r.king != null && r.king.equalsIgnoreCase(p.getName()) && AREA.contains(r.type)) return r;
        }
        return null;
    }

    @Override
    public boolean onCommand(CommandSender s, Command cmd, String label, String[] a) {
        if (a.length == 0 || a[0].equalsIgnoreCase("help")) { help(s); return true; }
        String sub = a[0].toLowerCase(Locale.ROOT);
        switch (sub) {
            case "list" -> {
                List<Realm> copy; synchronized (lock) { copy = new ArrayList<>(realms); }
                if (copy.isEmpty()) { s.sendMessage(msg("No realms yet.")); return true; }
                for (Realm r : copy)
                    s.sendMessage(Component.text("• ", NamedTextColor.GRAY).append(Component.text((r.flag != null ? r.flag + " " : "") + nice(r.name), TextColor.fromHexString(r.color)))
                            .append(Component.text(" (" + r.type + (r.king != null && !r.king.isEmpty() ? ", king " + r.king : "") + ")", NamedTextColor.GRAY)));
                return true;
            }
            case "info" -> {
                if (a.length < 2) { s.sendMessage(err("/realm info <name>")); return true; }
                Realm r = find(a[1]);
                if (r == null) { s.sendMessage(err("No realm called " + a[1])); return true; }
                s.sendMessage(Component.text((r.flag != null ? r.flag + " " : "") + nice(r.name), TextColor.fromHexString(r.color)).append(Component.text(" (" + r.type + ")", NamedTextColor.GRAY)));
                if (r.king != null && !r.king.isEmpty()) s.sendMessage(msg("King: " + r.king));
                if (r.members != null && !r.members.isEmpty()) s.sendMessage(msg("Members: " + String.join(", ", r.members)));
                if (r.desc != null && !r.desc.isEmpty()) s.sendMessage(Component.text(r.desc, NamedTextColor.GRAY));
                return true;
            }
            case "here" -> {
                if (!(s instanceof Player p)) return true;
                List<Realm> in = inside(p.getLocation());
                if (in.isEmpty()) s.sendMessage(msg("You are in the wilds. No realm here."));
                else for (Realm r : in) s.sendMessage(Component.text("You are in " + r.type + " ", NamedTextColor.AQUA).append(Component.text(nice(r.name), TextColor.fromHexString(r.color))));
                return true;
            }
            case "mymap" -> {
                if (!(s instanceof Player p)) return true;
                String tok = null;
                synchronized (tokens) {
                    for (Map.Entry<String, UUID> e : tokens.entrySet()) if (e.getValue().equals(p.getUniqueId())) tok = e.getKey();
                    if (tok == null) { tok = randomCode(20); tokens.put(tok, p.getUniqueId()); }
                }
                saveTokens();
                String url = getConfig().getString("public-url", "http://localhost:8125").replaceAll("/+$", "") + "/?me=" + tok;
                s.sendMessage(msg("Your personal map (shows your homes, only you have this link): "));
                s.sendMessage(Component.text(url, NamedTextColor.YELLOW).clickEvent(ClickEvent.openUrl(url)));
                s.sendMessage(Component.text("Don't share it. /realm newlink makes a new one.", NamedTextColor.GRAY));
                return true;
            }
            case "newlink" -> {
                if (!(s instanceof Player p)) return true;
                synchronized (tokens) { tokens.values().removeIf(u -> u.equals(p.getUniqueId())); }
                saveTokens();
                s.sendMessage(msg("Old link turned off. Type /realm mymap for a new one."));
                return true;
            }
            case "claim", "unclaim" -> {
                if (!(s instanceof Player p)) return true;
                Realm r = kingRealm(p, a, 1);
                if (r == null) { s.sendMessage(err("You are not the king of any realm. Ask the owner: /realm king <realm> <you>")); return true; }
                if (!canManage(s, r)) { s.sendMessage(err("Only the king of " + nice(r.name) + " can do that.")); return true; }
                if (!AREA.contains(r.type)) { s.sendMessage(err("You can only claim land for kingdoms, empires, regions and cities.")); return true; }
                if (!r.world.equals(worldKey(p.getLocation()))) { s.sendMessage(err(nice(r.name) + " is in another world.")); return true; }
                int cx = p.getLocation().getBlockX() >> 4, cz = p.getLocation().getBlockZ() >> 4;
                synchronized (lock) {
                    if (sub.equals("claim")) {
                        for (Realm o : realms) if (o != r && o.claims != null && o.world.equals(r.world))
                            for (int[] c : o.claims) if (c[0] == cx && c[1] == cz) { s.sendMessage(err("This chunk belongs to " + nice(o.name) + ".")); return true; }
                        if (r.claims == null) r.claims = new ArrayList<>();
                        for (int[] c : r.claims) if (c[0] == cx && c[1] == cz) { s.sendMessage(err("Already yours.")); return true; }
                        if (r.claims.size() >= getConfig().getInt("max-claims", 5000)) { s.sendMessage(err("Too many chunks claimed.")); return true; }
                        r.claims.add(new int[]{cx, cz});
                        s.sendMessage(msg("Claimed this chunk for " + nice(r.name) + " (" + r.claims.size() + " chunks)."));
                    } else {
                        if (r.claims == null || !r.claims.removeIf(c -> c[0] == cx && c[1] == cz)) { s.sendMessage(err("This chunk is not claimed by " + nice(r.name) + ".")); return true; }
                        s.sendMessage(msg("Unclaimed this chunk."));
                    }
                }
                save();
                return true;
            }
            case "member" -> {
                if (a.length < 4 || !(a[1].equalsIgnoreCase("add") || a[1].equalsIgnoreCase("remove"))) { s.sendMessage(err("/realm member add|remove <realm> <player>")); return true; }
                Realm r = find(a[2]);
                if (r == null) { s.sendMessage(err("No realm called " + a[2])); return true; }
                if (!canManage(s, r)) { s.sendMessage(err("Only the king or the owner can do that.")); return true; }
                if (!PLAYER.matcher(a[3]).matches()) { s.sendMessage(err("Bad player name.")); return true; }
                if (r.members == null) r.members = new ArrayList<>();
                if (a[1].equalsIgnoreCase("add")) {
                    if (r.members.stream().noneMatch(m -> m.equalsIgnoreCase(a[3]))) r.members.add(a[3]);
                    s.sendMessage(msg(a[3] + " is now a member of " + nice(r.name) + "."));
                } else {
                    r.members.removeIf(m -> m.equalsIgnoreCase(a[3]));
                    s.sendMessage(msg(a[3] + " left " + nice(r.name) + "."));
                }
                save();
                return true;
            }
            case "wars" -> {
                List<String[]> pairs = new ArrayList<>();
                synchronized (lock) {
                    for (Realm x : realms) for (Realm y : realms)
                        if (x.id.compareTo(y.id) < 0 && atWar(x, y)) pairs.add(new String[]{nice(x.name), nice(y.name)});
                }
                if (pairs.isEmpty()) s.sendMessage(msg("Peace everywhere. No wars."));
                else for (String[] w : pairs) s.sendMessage(Component.text("⚔ " + w[0] + " vs " + w[1], NamedTextColor.RED));
                return true;
            }
            case "flag" -> {
                if (a.length < 3) { s.sendMessage(err("/realm flag <realm> <emoji>")); return true; }
                Realm r = find(a[1]);
                if (r == null) { s.sendMessage(err("No realm called " + a[1])); return true; }
                if (!canManage(s, r)) { s.sendMessage(err("Only the king or the owner can do that.")); return true; }
                String f = String.join(" ", Arrays.copyOfRange(a, 2, a.length));
                r.flag = f.length() > 16 ? f.substring(0, 16) : f; save();
                s.sendMessage(msg("Flag of " + nice(r.name) + " is now " + r.flag));
                return true;
            }
            default -> { }
        }
        if (!s.hasPermission("realms.edit")) { s.sendMessage(err("Only the owner and admins can change realms.")); return true; }
        switch (sub) {
            case "password" -> {
                s.sendMessage(msg("Website editor password: ").append(Component.text(password, NamedTextColor.YELLOW)));
                s.sendMessage(Component.text("Don't share it with people who shouldn't edit the map.", NamedTextColor.GRAY));
                return true;
            }
            case "manhunt" -> {
                if (a.length >= 2 && a[1].equalsIgnoreCase("start")) { startManhunt(); s.sendMessage(msg("Manhunt map mode on: santa hidden, shown 15s every 5 min.")); }
                else { stopManhunt(); s.sendMessage(msg("Manhunt map mode off.")); }
                return true;
            }
            case "king" -> {
                if (a.length < 3) { s.sendMessage(err("/realm king <realm> <player|none>")); return true; }
                Realm r = find(a[1]);
                if (r == null) { s.sendMessage(err("No realm called " + a[1])); return true; }
                if (a[2].equalsIgnoreCase("none")) r.king = null;
                else if (PLAYER.matcher(a[2]).matches()) r.king = a[2];
                else { s.sendMessage(err("Bad player name.")); return true; }
                save(); s.sendMessage(msg(r.king == null ? nice(r.name) + " has no king now." : a[2] + " is now the ruler of " + nice(r.name) + "!"));
                return true;
            }
            case "war", "peace" -> {
                if (a.length < 3) { s.sendMessage(err("/realm " + sub + " <realm> <realm>")); return true; }
                Realm x = find(a[1]), y = find(a[2]);
                if (x == null || y == null) { s.sendMessage(err("No realm called " + (x == null ? a[1] : a[2]))); return true; }
                if (x == y) { s.sendMessage(err("A realm can't fight itself.")); return true; }
                boolean war = sub.equals("war");
                synchronized (lock) {
                    if (war == atWar(x, y)) { s.sendMessage(err(nice(x.name) + " and " + nice(y.name) + (war ? " are already at war." : " are not at war."))); return true; }
                    setRel(x, y, war); setRel(y, x, war);
                }
                save();
                announce(war, x.name, y.name);
                return true;
            }
            case "delete" -> {
                if (a.length < 2) { s.sendMessage(err("/realm delete <name>")); return true; }
                Realm r = find(a[1]);
                if (r == null) { s.sendMessage(err("No realm called " + a[1])); return true; }
                synchronized (lock) { realms.remove(r); }
                save(); s.sendMessage(msg("Deleted " + nice(r.name) + "."));
                return true;
            }
            case "color" -> {
                if (a.length < 3) { s.sendMessage(err("/realm color <name> <color>")); return true; }
                Realm r = find(a[1]);
                if (r == null) { s.sendMessage(err("No realm called " + a[1])); return true; }
                r.color = color(a[2], r.type); save(); s.sendMessage(msg("Color of " + nice(r.name) + " is now " + r.color + "."));
                return true;
            }
            case "desc" -> {
                if (a.length < 3) { s.sendMessage(err("/realm desc <name> <text>")); return true; }
                Realm r = find(a[1]);
                if (r == null) { s.sendMessage(err("No realm called " + a[1])); return true; }
                String d = String.join(" ", Arrays.copyOfRange(a, 2, a.length));
                r.desc = d.length() > 500 ? d.substring(0, 500) : d; save(); s.sendMessage(msg("Description set."));
                return true;
            }
            default -> { }
        }
        if (!(s instanceof Player p)) { s.sendMessage("Players only."); return true; }
        UUID u = p.getUniqueId();
        switch (sub) {
            case "kingdom", "empire", "region" -> {
                if (a.length < 2) { s.sendMessage(err("/realm " + sub + " <name> [color]")); return true; }
                if (find(a[1]) != null) { s.sendMessage(err("That name is taken.")); return true; }
                Realm r = new Realm();
                r.id = UUID.randomUUID().toString(); r.name = a[1]; r.type = sub; r.color = color(a.length > 2 ? a[2] : null, sub);
                r.world = worldKey(p.getLocation()); r.points = new ArrayList<>();
                drawing.put(u, r);
                s.sendMessage(msg("Drawing " + sub + " " + nice(r.name) + ". Walk to each corner and type /realm point. Then /realm finish."));
            }
            case "point" -> {
                Realm r = drawing.get(u);
                if (r == null) { s.sendMessage(err("Start first with /realm kingdom|empire|region <name>.")); return true; }
                if (!r.world.equals(worldKey(p.getLocation()))) { s.sendMessage(err("Stay in the same world.")); return true; }
                r.points.add(new double[]{p.getLocation().getBlockX(), p.getLocation().getBlockZ()});
                s.sendMessage(msg("Corner " + r.points.size() + " added at " + p.getLocation().getBlockX() + ", " + p.getLocation().getBlockZ() + "."));
            }
            case "undo" -> {
                Realm r = drawing.get(u);
                if (r == null || r.points.isEmpty()) { s.sendMessage(err("Nothing to undo.")); return true; }
                r.points.remove(r.points.size() - 1); s.sendMessage(msg("Removed last corner. " + r.points.size() + " left."));
            }
            case "cancel" -> { drawing.remove(u); s.sendMessage(msg("Drawing cancelled.")); }
            case "finish" -> {
                Realm r = drawing.get(u);
                if (r == null) { s.sendMessage(err("You're not drawing anything.")); return true; }
                String e = check(r);
                if (e != null) { s.sendMessage(err("Can't finish: " + e)); return true; }
                drawing.remove(u);
                synchronized (lock) { realms.add(r); }
                save();
                s.sendMessage(msg(nice(r.name) + " is on the map now!"));
            }
            case "city" -> {
                if (a.length < 2) { s.sendMessage(err("/realm city <name> [color]")); return true; }
                if (find(a[1]) != null) { s.sendMessage(err("That name is taken.")); return true; }
                Realm r = new Realm();
                r.id = UUID.randomUUID().toString(); r.name = a[1]; r.type = "city"; r.color = color(a.length > 2 ? a[2] : null, "city");
                r.world = worldKey(p.getLocation()); r.x = (double) p.getLocation().getBlockX(); r.z = (double) p.getLocation().getBlockZ();
                synchronized (lock) { realms.add(r); }
                save();
                s.sendMessage(msg("City " + nice(r.name) + " is on the map now!"));
            }
            default -> help(s);
        }
        return true;
    }

    @Override
    public List<String> onTabComplete(CommandSender s, Command c, String l, String[] a) {
        List<String> out = new ArrayList<>();
        String a0 = a[0].toLowerCase(Locale.ROOT);
        if (a.length == 1) {
            List<String> subs = new ArrayList<>(List.of("help", "here", "list", "info", "mymap", "newlink", "claim", "unclaim", "member", "flag"));
            if (s.hasPermission("realms.edit")) subs.addAll(List.of("kingdom", "empire", "region", "point", "undo", "finish", "cancel", "city",
                    "king", "color", "desc", "delete", "password", "manhunt", "war", "peace"));
            subs.add("wars");
            for (String x : subs) if (x.startsWith(a0)) out.add(x);
            return out;
        }
        if (a.length == 2 && a0.equals("member")) return List.of("add", "remove");
        if (a.length == 2 && a0.equals("manhunt")) return List.of("start", "stop");
        int nameIdx = a0.equals("member") ? 3 : 2;
        if ((a.length == 2 || a.length == 3) && (a0.equals("war") || a0.equals("peace"))) {
            synchronized (lock) { for (Realm r : realms) if (r.name.toLowerCase(Locale.ROOT).startsWith(a[a.length - 1].toLowerCase(Locale.ROOT))) out.add(r.name); }
            return out;
        }
        if (a.length == nameIdx && List.of("delete", "color", "desc", "info", "king", "flag", "claim", "unclaim", "member").contains(a0)) {
            synchronized (lock) { for (Realm r : realms) if (r.name.toLowerCase(Locale.ROOT).startsWith(a[a.length - 1].toLowerCase(Locale.ROOT))) out.add(r.name); }
            return out;
        }
        if (a.length == 3 && (List.of("kingdom", "empire", "region", "city").contains(a0) || a0.equals("color"))) {
            for (String x : new TreeSet<>(COLORS.keySet())) if (x.startsWith(a[2].toLowerCase(Locale.ROOT))) out.add(x);
            return out;
        }
        return null; // player names
    }

    // ------------------------------------------------------------------ wars

    private static boolean has(List<String> l, Realm r) {
        if (l == null) return false;
        for (String s : l) if (s.equals(r.id) || s.equalsIgnoreCase(r.name)) return true;
        return false;
    }

    /** At war if either side says so. */
    static boolean atWar(Realm x, Realm y) { return has(x.wars, y) || has(y.wars, x); }

    /** war = put y in x's war list (and out of its allies); peace = take it out. */
    private static void setRel(Realm x, Realm y, boolean war) {
        if (x.wars == null) x.wars = new ArrayList<>();
        x.wars.removeIf(s -> s.equals(y.id) || s.equalsIgnoreCase(y.name));
        if (war) {
            x.wars.add(y.id);
            if (x.allies != null) x.allies.removeIf(s -> s.equals(y.id) || s.equalsIgnoreCase(y.name));
        }
    }

    /** Wars that started or ended between the old and the new map (from the web editor). */
    private static List<String[]> warChanges(List<Realm> before, List<Realm> after) {
        List<String[]> out = new ArrayList<>();
        for (int i = 0; i < after.size(); i++) for (int j = i + 1; j < after.size(); j++) {
            Realm x = after.get(i), y = after.get(j);
            if (x == null || y == null || x.id == null || y.id == null) continue;
            Realm ox = null, oy = null;
            for (Realm o : before) { if (x.id.equals(o.id)) ox = o; if (y.id.equals(o.id)) oy = o; }
            boolean was = ox != null && oy != null && atWar(ox, oy), is = atWar(x, y);
            if (was != is) out.add(new String[]{is ? "war" : "peace", x.name, y.name});
        }
        return out;
    }

    private void announce(boolean war, String x, String y) {
        Component title = war ? Component.text("⚔ WAR ⚔", NamedTextColor.DARK_RED) : Component.text("☮ PEACE ☮", NamedTextColor.GREEN);
        Component sub = Component.text(nice(x) + (war ? " is at war with " : " made peace with ") + nice(y), war ? NamedTextColor.RED : NamedTextColor.AQUA);
        for (Player p : Bukkit.getOnlinePlayers()) {
            p.showTitle(Title.title(title, sub, Title.Times.times(Duration.ofMillis(300), Duration.ofMillis(3500), Duration.ofMillis(800))));
            p.playSound(p.getLocation(), war ? org.bukkit.Sound.ENTITY_WITHER_SPAWN : org.bukkit.Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.8f, war ? 0.8f : 1f);
        }
        Bukkit.broadcast(war ? Component.text("⚔ WAR! " + nice(x) + " and " + nice(y) + " are now at war. Their guards will attack each other's people.", NamedTextColor.RED)
                : Component.text("☮ " + nice(x) + " and " + nice(y) + " made peace.", NamedTextColor.GREEN));
    }

    // ------------------------------------------------------------------ entering realms

    private static boolean inPoly(double x, double z, List<double[]> pts) {
        boolean in = false;
        for (int i = 0, j = pts.size() - 1; i < pts.size(); j = i++) {
            double xi = pts.get(i)[0], zi = pts.get(i)[1], xj = pts.get(j)[0], zj = pts.get(j)[1];
            if ((zi > z) != (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) in = !in;
        }
        return in;
    }

    private static boolean contains(Realm r, double x, double z) {
        if (r.points != null && r.points.size() >= 3 && inPoly(x, z, r.points)) return true;
        if (r.claims != null) {
            int cx = (int) Math.floor(x) >> 4, cz = (int) Math.floor(z) >> 4;
            for (int[] c : r.claims) if (c[0] == cx && c[1] == cz) return true;
        }
        return false;
    }

    /** Realms at this spot: smallest kind first. */
    private List<Realm> inside(Location l) {
        String w = worldKey(l);
        double x = l.getX(), z = l.getZ();
        List<Realm> out = new ArrayList<>();
        synchronized (lock) {
            for (String t : List.of("city", "region", "empire", "kingdom"))
                for (Realm r : realms) if (t.equals(r.type) && w.equals(r.world) && contains(r, x, z)) out.add(r);
        }
        return out;
    }

    @EventHandler(ignoreCancelled = true)
    public void onMove(PlayerMoveEvent e) {
        if (!getConfig().getBoolean("enter-messages", true)) return;
        if (e.getFrom().getBlockX() == e.getTo().getBlockX() && e.getFrom().getBlockZ() == e.getTo().getBlockZ()) return;
        Player p = e.getPlayer();
        List<Realm> in = inside(e.getTo());
        String now = in.isEmpty() ? "" : in.get(0).id;
        String before = lastInside.getOrDefault(p.getUniqueId(), "");
        if (now.equals(before)) return;
        lastInside.put(p.getUniqueId(), now);
        if (in.isEmpty()) {
            p.sendActionBar(Component.text("Leaving into the wilds", NamedTextColor.GRAY));
            return;
        }
        Realm r = in.get(0);
        String typeName = r.type.substring(0, 1).toUpperCase() + r.type.substring(1);
        Component sub = in.size() > 1 ? Component.text(typeName + ", part of " + nice(in.get(1).name), NamedTextColor.GRAY)
                : Component.text(typeName + (r.king != null && !r.king.isEmpty() ? " of king " + r.king : ""), NamedTextColor.GRAY);
        p.showTitle(Title.title(Component.text((r.flag != null ? r.flag + " " : "") + nice(r.name), TextColor.fromHexString(r.color)), sub,
                Title.Times.times(Duration.ofMillis(300), Duration.ofMillis(1500), Duration.ofMillis(500))));
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent e) { lastInside.remove(e.getPlayer().getUniqueId()); drawing.remove(e.getPlayer().getUniqueId()); }
}
