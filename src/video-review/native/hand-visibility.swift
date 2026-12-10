import Foundation
import Vision

struct Frame: Decodable {
    let jpeg: String
}

struct Observation: Encodable {
    let handCount: Int?
}

func observe(_ frame: Frame) -> Observation {
    guard let data = Data(base64Encoded: frame.jpeg) else {
        return Observation(handCount: nil)
    }
    let request = VNDetectHumanHandPoseRequest()
    request.maximumHandCount = 2
    do {
        try VNImageRequestHandler(data: data, orientation: .up).perform([request])
        let count = try (request.results ?? []).filter { observation in
            let points = try observation.recognizedPoints(.all)
            return points.values.filter { $0.confidence >= 0.4 }.count >= 4
        }.count
        return Observation(handCount: count)
    } catch {
        return Observation(handCount: nil)
    }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
let frames = try JSONDecoder().decode([Frame].self, from: input)
let observations = frames.map(observe)
FileHandle.standardOutput.write(try JSONEncoder().encode(observations))
