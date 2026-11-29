#include <cstddef>
#include <vector>

int main() {
    std::vector<unsigned char> memory(512ULL * 1024 * 1024);
    for (std::size_t index = 0; index < memory.size(); index += 4096) {
        memory[index] = 1;
    }
    return memory[0];
}
