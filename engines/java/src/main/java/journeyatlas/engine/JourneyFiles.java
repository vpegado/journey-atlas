package journeyatlas.engine;

import java.io.FileOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import java.util.stream.Stream;

/**
 * Helpers for hosts that keep journeys, component schemas, copy and analytics in files. The engine
 * itself takes values, so a host can as well read them from a database, a CMS or the classpath.
 */
public final class JourneyFiles {
    private JourneyFiles() {}

    private static List<Path> jsonFiles(Path dir) {
        try (Stream<Path> files = Files.list(dir)) {
            return files.filter(f -> f.toString().endsWith(".json")).sorted().toList();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static Object readJson(Path file) {
        try {
            return Json.parse(Files.readString(file));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } catch (RuntimeException e) {
            throw new IllegalArgumentException(file + ": not valid JSON: " + e.getMessage(), e);
        }
    }

    /** Every {@code *.json} journey file in the folders, in name order, each with its path as its source. */
    public static List<JourneyAtlas.Source> readJourneyDirs(List<Path> dirs) {
        List<JourneyAtlas.Source> out = new ArrayList<>();
        for (Path dir : dirs) {
            for (Path file : jsonFiles(dir)) out.add(new JourneyAtlas.Source(file.toString(), readJson(file)));
        }
        return out;
    }

    /**
     * The journey files in the folders, in name order, each as its text and its path relative to base,
     * such as the repository's root: for the journey editor's journeySources.
     */
    public static List<JourneyAtlas.SourceFile> readJourneySources(List<Path> dirs, Path base) {
        List<Path> files = new ArrayList<>();
        for (Path dir : dirs) files.addAll(jsonFiles(dir));
        return readSources(files, base);
    }

    /** Files' text, each with its path relative to base: for the journey editor's copySources. */
    public static List<JourneyAtlas.SourceFile> readSources(List<Path> files, Path base) {
        List<JourneyAtlas.SourceFile> out = new ArrayList<>();
        for (Path file : files) {
            String path = base.toAbsolutePath().normalize().relativize(file.toAbsolutePath().normalize()).toString().replace('\\', '/');
            try {
                out.add(new JourneyAtlas.SourceFile(path, Files.readString(file)));
            } catch (IOException e) {
                throw new UncheckedIOException(file + ": " + e.getMessage(), e);
            }
        }
        return out;
    }

    /** Every {@code *.json} file in a folder, in name order: for component schemas. */
    public static List<Object> readJsonDir(Path dir) {
        return jsonFiles(dir).stream().map(JourneyFiles::readJson).toList();
    }

    /** Copy catalog files, in the order given, which is the order they are merged in. */
    public static List<Object> readCopyFiles(List<Path> files) {
        return files.stream().map(JourneyFiles::readJson).toList();
    }

    /** The JSON values in newline-delimited JSON files, such as analytics logs. Missing files and lines that are not JSON are skipped. */
    public static List<Object> readNdjson(List<Path> files) {
        List<Object> out = new ArrayList<>();
        for (Path file : files) {
            if (!Files.exists(file)) continue;
            List<String> lines;
            try {
                lines = Files.readAllLines(file);
            } catch (IOException e) {
                continue;
            }
            for (String line : lines) {
                if (line.isBlank()) continue;
                try {
                    out.add(Json.parse(line));
                } catch (RuntimeException e) {
                    // Not JSON: skipped.
                }
            }
        }
        return out;
    }

    /**
     * An analytics sink that appends one JSON line per event to a file, or to standard output for
     * "-". The file is opened once; each event is one unbuffered write, so the log is complete as
     * soon as a request has been answered.
     */
    public static Consumer<Map<String, Object>> ndjsonSink(String target) {
        if (target.equals("-")) {
            return event -> {
                synchronized (System.out) {
                    System.out.print(Json.write(event) + "\n");
                    System.out.flush();
                }
            };
        }
        try {
            Path path = Path.of(target).toAbsolutePath();
            Files.createDirectories(path.getParent());
            FileOutputStream out = new FileOutputStream(path.toFile(), true);
            return event -> {
                byte[] line = (Json.write(event) + "\n").getBytes(StandardCharsets.UTF_8);
                synchronized (out) {
                    try {
                        out.write(line);
                    } catch (IOException e) {
                        throw new UncheckedIOException(e);
                    }
                }
            };
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
