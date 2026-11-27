using Microsoft.Data.Sqlite;

namespace ProfessorChatBenchmarkMaui;

internal sealed record HistoryRow(string Id, string? ParentId, string Role, string Body);
internal sealed record SeedInput(string FixtureId, HistoryRow[] Rows);

internal static class HistoryStore
{
    internal static List<HistoryRow> SeedAndRead(SeedInput input)
    {
        var directory = Path.Combine(FileSystem.AppDataDirectory, "ProfessorChatBenchmarkMaui");
        Directory.CreateDirectory(directory);
        var config = new SqliteConnectionStringBuilder
        {
            DataSource = Path.Combine(directory, "benchmark.sqlite3"),
            Pooling = false,
        };
        using var connection = new SqliteConnection(config.ConnectionString);
        connection.Open();
        Execute(connection, null, """
            CREATE TABLE IF NOT EXISTS history (
                fixture_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                id TEXT NOT NULL,
                parent_id TEXT,
                role TEXT NOT NULL,
                body TEXT NOT NULL,
                PRIMARY KEY(fixture_id, position)
            )
            """);

        using (var transaction = connection.BeginTransaction())
        {
            Execute(connection, transaction, "DELETE FROM history WHERE fixture_id = $fixture",
                ("$fixture", input.FixtureId));

            using var insert = connection.CreateCommand();
            insert.Transaction = transaction;
            insert.CommandText = """
                INSERT INTO history(fixture_id, position, id, parent_id, role, body)
                VALUES ($fixture, $position, $id, $parent, $role, $body)
                """;
            insert.Parameters.AddWithValue("$fixture", input.FixtureId);
            var position = insert.Parameters.Add("$position", SqliteType.Integer);
            var id = insert.Parameters.Add("$id", SqliteType.Text);
            var parent = insert.Parameters.Add("$parent", SqliteType.Text);
            var role = insert.Parameters.Add("$role", SqliteType.Text);
            var body = insert.Parameters.Add("$body", SqliteType.Text);
            insert.Prepare();
            for (var index = 0; index < input.Rows.Length; index++)
            {
                var row = input.Rows[index];
                position.Value = index;
                id.Value = row.Id;
                parent.Value = (object?)row.ParentId ?? DBNull.Value;
                role.Value = row.Role;
                body.Value = row.Body;
                insert.ExecuteNonQuery();
            }
            transaction.Commit();
        }

        using var query = connection.CreateCommand();
        query.CommandText = """
            SELECT id, parent_id, role, body FROM history WHERE fixture_id = $fixture ORDER BY position
            """;
        query.Parameters.AddWithValue("$fixture", input.FixtureId);
        using var reader = query.ExecuteReader();
        var rows = new List<HistoryRow>();
        while (reader.Read())
        {
            rows.Add(new HistoryRow(reader.GetString(0), reader.IsDBNull(1) ? null : reader.GetString(1),
                reader.GetString(2), reader.GetString(3)));
        }
        return rows;
    }

    private static void Execute(SqliteConnection connection, SqliteTransaction? transaction, string sql,
        params (string Name, object Value)[] parameters)
    {
        using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = sql;
        foreach (var (name, value) in parameters)
        {
            command.Parameters.AddWithValue(name, value);
        }
        command.ExecuteNonQuery();
    }
}
